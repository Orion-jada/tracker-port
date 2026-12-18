<script lang="ts">
  import { prefs } from "../state/prefs.svelte";
  import type { LabSession } from "../state/store.svelte";
  import { workspace } from "../state/store.svelte";
  import {
    demoActionLabel,
    TUTORIAL_CHAPTERS,
    type TutorialChapter,
    type TutorialSection,
  } from "../tutorial/chapters";
  import Icons from "./Icons.svelte";

  interface Props {
    doc: LabSession;
  }

  let { doc }: Props = $props();

  let tocOpen = $state(false);
  /** The live step in progress: the chapter's main demo or its secondary one. */
  let runningDemo = $state<"primary" | "secondary" | null>(null);
  /** One-line engine result a live step reported, for the chapter that ran it. */
  let demoResult = $state<{ chapterId: string; text: string } | null>(null);
  let bodyEl = $state<HTMLDivElement | null>(null);

  const total = TUTORIAL_CHAPTERS.length;
  const stepIndex = $derived(Math.max(0, Math.min(total - 1, doc.tutorialStepIndex)));
  const chapter = $derived<TutorialChapter>(TUTORIAL_CHAPTERS[stepIndex]!);

  const chapterCompleted = $derived(
    TUTORIAL_CHAPTERS.map((ch) => ch.tasks.length > 0 && ch.tasks.every((t) => t.check(doc)))
  );
  const completedCount = $derived(chapterCompleted.filter(Boolean).length);
  const currentComplete = $derived(chapterCompleted[stepIndex] ?? false);
  const resultText = $derived(demoResult?.chapterId === chapter.id ? demoResult.text : "");
  const demoBusy = $derived(runningDemo !== null || doc.trackingActive);

  const sections = $derived.by(() => {
    const groups: { name: TutorialSection; items: { ch: TutorialChapter; idx: number }[] }[] = [];
    for (let i = 0; i < TUTORIAL_CHAPTERS.length; i++) {
      const ch = TUTORIAL_CHAPTERS[i]!;
      const last = groups.at(-1);
      if (!last || last.name !== ch.section) {
        groups.push({ name: ch.section, items: [{ ch, idx: i }] });
      } else {
        last.items.push({ ch, idx: i });
      }
    }
    return groups;
  });

  // Gently spotlight the relevant UI controls for the active chapter
  $effect(() => {
    if (typeof document === "undefined") return;
    const targets = tocOpen ? [] : chapter.targets;
    // Some targets mount later (the Track tool's controls, tracking results, graph
    // controls for the plotted quantity): look again when those change
    void prefs.tool;
    void doc.lastTrackingBatch;
    void doc.trackingActive;
    void doc.primaryQuantity;
    void doc.measurementView;
    const els: HTMLElement[] = [];
    for (const id of targets) {
      for (const el of document.querySelectorAll<HTMLElement>(`[data-tutorial-target="${id}"]`)) {
        el.dataset.tutorialPulse = "true";
        els.push(el);
      }
    }
    return () => {
      for (const el of els) {
        delete el.dataset.tutorialPulse;
      }
    };
  });

  // Scroll guide body to top when switching chapters
  $effect(() => {
    void stepIndex;
    if (bodyEl) bodyEl.scrollTop = 0;
  });

  function goTo(idx: number) {
    doc.tutorialStepIndex = Math.max(0, Math.min(total - 1, idx));
    tocOpen = false;
  }

  async function runDemo(kind: "primary" | "secondary" = "primary") {
    if (runningDemo) return;
    const ch = chapter;
    const secondary = ch.secondaryDemo;
    if (kind === "secondary" && !secondary) return;
    runningDemo = kind;
    demoResult = null;
    try {
      const result = kind === "secondary" && secondary ? await secondary.run(doc) : await ch.demo(doc);
      if (typeof result === "string" && result) demoResult = { chapterId: ch.id, text: result };
    } catch (err) {
      workspace.notify(
        "error",
        err instanceof Error ? err.message : "Could not run tutorial step."
      );
    } finally {
      runningDemo = null;
    }
  }

  function finishTutorial() {
    doc.tutorialOpen = false;
    workspace.notify(
      "success",
      "Tutorial complete! Reopen Guide anytime from the top bar, or open your own video with ⌘O."
    );
  }
</script>

<aside class="guide-rail" aria-label="Interactive Ball Toss Tutorial">
  <div class="progress-track" aria-hidden="true">
    <div class="progress-fill" style="width: {((stepIndex + 1) / total) * 100}%;"></div>
  </div>

  <header class="rail-head">
    <div class="head-left">
      <span class="head-icon" aria-hidden="true"><Icons name="book" size={14} /></span>
      <span class="head-title">Tutorial</span>
      <span class="head-count num" title={`${completedCount} of ${total} chapters completed`}>
        {completedCount}/{total}
      </span>
    </div>
    <div class="head-acts">
      <button
        type="button"
        class="btn-ghost icon-btn sm-btn"
        aria-pressed={tocOpen}
        aria-label={tocOpen ? "Back to current chapter" : `Browse all ${total} chapters`}
        title={tocOpen ? "Current chapter" : `All ${total} chapters`}
        onclick={() => (tocOpen = !tocOpen)}
      >
        <Icons name="list" size={14} />
      </button>
      <button
        type="button"
        class="btn-ghost icon-btn sm-btn"
        aria-label="Hide tutorial guide"
        title="Hide guide (reopen via Guide in the top bar)"
        onclick={() => (doc.tutorialOpen = false)}
      >
        <Icons name="close" size={11} />
      </button>
    </div>
  </header>

  <div class="rail-body" bind:this={bodyEl}>
    {#if tocOpen}
      <nav class="toc" aria-label="Tutorial chapters">
        {#each sections as sec (sec.name)}
          <div class="toc-section">
            <h2 class="toc-heading">{sec.name}</h2>
            <ol class="toc-list">
              {#each sec.items as item (item.ch.id)}
                {@const active = item.idx === stepIndex}
                {@const done = chapterCompleted[item.idx]}
                <li>
                  <button
                    type="button"
                    class="toc-item"
                    class:active
                    class:done
                    aria-current={active ? "step" : undefined}
                    onclick={() => goTo(item.idx)}
                  >
                    <span class="toc-badge num">
                      {#if done}
                        <Icons name="check" size={10} />
                      {:else}
                        {item.ch.number}
                      {/if}
                    </span>
                    <span class="toc-title">{item.ch.title}</span>
                  </button>
                </li>
              {/each}
            </ol>
          </div>
        {/each}
      </nav>
    {:else}
      <div class="chapter">
        <div class="kicker">
          <span>{chapter.section}</span>
          <span class="dot" aria-hidden="true">·</span>
          <span class="num">{chapter.number} of {total}</span>
        </div>

        <h1 class="chapter-title">{chapter.title}</h1>
        <p class="chapter-summary">{chapter.summary}</p>

        <section class="tasks-card" aria-label="Hands-on steps">
          <div class="section-label">Try it live</div>
          <ul class="task-list">
            {#each chapter.tasks as task (task.id)}
              {@const done = task.check(doc)}
              <li class="task-row" class:done>
                <span class="task-check" aria-hidden="true">
                  {#if done}
                    <Icons name="check" size={10} />
                  {/if}
                </span>
                <span class="task-text">{task.label}</span>
              </li>
            {/each}
          </ul>

          <div class="demo-actions">
            <button
              type="button"
              class="btn demo-btn"
              disabled={demoBusy}
              onclick={() => void runDemo()}
            >
              <Icons name="spark" size={13} />
              <span>{runningDemo === "primary" ? "Running live step…" : chapter.demoLabel}</span>
            </button>
            {#if chapter.secondaryDemo}
              <button
                type="button"
                class="btn-ghost secondary-demo-btn"
                disabled={demoBusy}
                onclick={() => void runDemo("secondary")}
              >
                {runningDemo === "secondary" ? "Running live step…" : demoActionLabel(chapter.secondaryDemo, doc)}
              </button>
            {/if}
            <!-- What the engine actually returned for the last live step -->
            <p class="demo-result num" class:shown={resultText !== ""} aria-live="polite">{resultText}</p>
          </div>
        </section>

        <section class="notes-block" aria-label="Capabilities and physics details">
          <div class="section-label">How it works</div>
          <dl class="notes-list">
            {#each chapter.notes as note (note.label)}
              <div class="note-item">
                <dt>{note.label}</dt>
                <dd>{note.text}</dd>
              </div>
            {/each}
          </dl>
        </section>
      </div>
    {/if}
  </div>

  <footer class="rail-foot">
    <button
      type="button"
      class="btn foot-btn"
      disabled={stepIndex === 0}
      onclick={() => goTo(stepIndex - 1)}
    >
      <Icons name="chevron-left" size={12} />
      <span>Back</span>
    </button>

    <button
      type="button"
      class="btn-ghost foot-step num"
      title={`Browse all ${total} chapters`}
      onclick={() => (tocOpen = !tocOpen)}
    >
      {chapter.number} / {total}
    </button>

    {#if stepIndex < total - 1}
      <button
        type="button"
        class="btn foot-btn"
        class:btn-primary={currentComplete}
        onclick={() => goTo(stepIndex + 1)}
      >
        <span>Next</span>
        <Icons name="chevron-right" size={12} />
      </button>
    {:else}
      <button type="button" class="btn btn-primary foot-btn" onclick={finishTutorial}>
        <span>Finish</span>
      </button>
    {/if}
  </footer>
</aside>

<style>
  .guide-rail {
    position: relative;
    width: 304px;
    flex: 0 0 304px;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-surface);
    border-right: 1px solid var(--border);
    overflow: hidden;
  }

  .progress-track {
    height: 2px;
    width: 100%;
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

  /* --- Header ---------------------------------------------------------- */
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
    min-width: 0;
  }

  .head-icon {
    display: inline-flex;
    color: var(--text-secondary);
  }

  .head-title {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--text-primary);
  }

  .head-count {
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-muted);
    padding: 1px 6px;
    border-radius: 99px;
    background: var(--bg-subtle);
  }

  .head-acts {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }

  .sm-btn {
    width: 24px;
    min-width: 24px;
    height: 24px;
  }

  /* --- Scrollable body ------------------------------------------------- */
  .rail-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 14px 14px 18px;
  }

  .chapter {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .kicker {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.02em;
    text-transform: uppercase;
    color: var(--text-muted);
  }

  .kicker .dot {
    opacity: 0.6;
  }

  .chapter-title {
    margin: -4px 0 0;
    font-size: 15px;
    line-height: 1.28;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--text-primary);
  }

  .chapter-summary {
    margin: 0;
    font-size: var(--text-sm);
    line-height: 1.5;
    color: var(--text-secondary);
    text-wrap: pretty;
    -webkit-user-select: text;
    user-select: text;
  }

  .section-label {
    font-size: var(--text-2xs);
    font-weight: 600;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: var(--text-muted);
  }

  /* --- Hands-on tasks card --------------------------------------------- */
  .tasks-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 11px 12px;
    border-radius: var(--radius-md);
    background: var(--bg-chrome);
    border: 1px solid var(--border);
  }

  .task-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .task-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    font-size: var(--text-sm);
    line-height: 1.4;
    color: var(--text-primary);
  }

  .task-row.done .task-text {
    color: var(--text-secondary);
  }

  .task-check {
    width: 16px;
    height: 16px;
    margin-top: 1px;
    flex-shrink: 0;
    border-radius: 50%;
    border: 1.5px solid var(--border-strong);
    background: var(--bg-surface);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: #ffffff;
  }

  .task-row.done .task-check {
    border-color: var(--status-ok);
    background: var(--status-ok);
  }

  .task-text {
    flex: 1;
    min-width: 0;
    text-wrap: pretty;
  }

  .demo-actions {
    display: flex;
    flex-direction: column;
  }

  .demo-btn {
    width: 100%;
    height: 28px;
    margin-top: 2px;
    justify-content: center;
    gap: 6px;
    font-size: var(--text-xs);
  }

  .secondary-demo-btn {
    width: 100%;
    height: var(--control-h-sm);
    margin-top: 4px;
    justify-content: center;
    font-size: var(--text-xs);
  }

  .demo-result {
    margin: 0;
    font-size: var(--text-xs);
    line-height: 1.45;
    color: var(--text-secondary);
    text-wrap: pretty;
    -webkit-user-select: text;
    user-select: text;
  }

  .demo-result.shown {
    margin-top: 8px;
    padding-left: 9px;
    border-left: 2px solid var(--border-strong);
  }

  /* --- Deep-dive notes ------------------------------------------------- */
  .notes-block {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: 4px;
  }

  .notes-list {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
    -webkit-user-select: text;
    user-select: text;
  }

  .note-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-left: 9px;
    border-left: 2px solid var(--border-strong);
  }

  .note-item dt {
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--text-primary);
  }

  .note-item dd {
    margin: 0;
    font-size: var(--text-xs);
    line-height: 1.48;
    color: var(--text-secondary);
    text-wrap: pretty;
  }

  /* --- Table of Contents ----------------------------------------------- */
  .toc {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .toc-section {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .toc-heading {
    margin: 0;
    padding: 0 6px;
    font-size: var(--text-2xs);
    font-weight: 600;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: var(--text-muted);
  }

  .toc-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .toc-item {
    width: 100%;
    min-height: 28px;
    padding: 4px 6px;
    justify-content: flex-start;
    gap: 8px;
    border: none;
    border-radius: var(--radius-sm);
    text-align: left;
    color: var(--text-secondary);
    white-space: normal;
  }

  @media (hover: hover) {
    .toc-item:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
  }

  .toc-item.active {
    background: var(--bg-active);
    color: var(--text-primary);
    font-weight: 500;
  }

  .toc-badge {
    width: 18px;
    height: 18px;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font-size: 10.5px;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .toc-item.active .toc-badge {
    background: var(--accent);
    color: var(--accent-text);
  }

  .toc-item.done .toc-badge {
    background: var(--status-ok);
    color: #ffffff;
  }

  .toc-title {
    font-size: var(--text-xs);
    line-height: 1.3;
  }

  /* --- Footer ---------------------------------------------------------- */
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
    height: 24px;
    padding: 0 8px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }

  /* Narrow windows: float as a clean left drawer so stage & graph stay spacious */
  @media (max-width: 1060px) {
    .guide-rail {
      position: absolute;
      top: 0;
      bottom: 0;
      left: 0;
      z-index: 35;
      box-shadow: var(--shadow-dialog);
    }
  }
</style>
