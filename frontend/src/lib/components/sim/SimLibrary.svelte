<script lang="ts">
  import { LABS, type MiniLab } from "../../sim/labs";
  import { CORE_MODELS, LIBRARY_GROUPS, MODEL_VIEWS } from "../../sim/models";
  import type { SimDocument } from "../../sim/simDoc.svelte";
  import Icons from "../Icons.svelte";
  import LibraryThumb from "./LibraryThumb.svelte";

  interface Props {
    doc: SimDocument;
    onOpenLab: (lab: MiniLab) => void;
  }
  let { doc, onOpenLab }: Props = $props();

  let tab = $state<"models" | "labs">("models");
  let query = $state("");

  const q = $derived(query.trim().toLowerCase());
  const groups = $derived(
    LIBRARY_GROUPS.map((g) => ({
      name: g,
      views: MODEL_VIEWS.filter((v) => v.group === g && (!q || `${v.title} ${v.blurb} ${v.type}`.toLowerCase().includes(q))).sort(
        (a, b) => Number(!CORE_MODELS.includes(a.type)) - Number(!CORE_MODELS.includes(b.type))
      ),
    })).filter((g) => g.views.length)
  );
  const labs = $derived(LABS.filter((l) => !q || `${l.title} ${l.summary}`.toLowerCase().includes(q)));
  const viewByType = $derived(new Map(MODEL_VIEWS.map((v) => [v.type, v])));
</script>

<nav class="library" aria-label="Simulation library">
  <div class="head">
    <div class="seg" role="tablist" aria-label="Library">
      <button type="button" role="tab" class="seg-item" aria-selected={tab === "models"} onclick={() => (tab = "models")}>Models</button>
      <button type="button" role="tab" class="seg-item" aria-selected={tab === "labs"} onclick={() => (tab = "labs")}>Guided labs</button>
    </div>
    <input class="search" type="text" placeholder="Search" aria-label="Search the library" bind:value={query} />
  </div>
  <div class="list">
    {#if tab === "models"}
      {#each groups as g (g.name)}
        <h2 class="group">{g.name}</h2>
        <ul>
          {#each g.views as v (v.type)}
            {@const current = doc.config.model.type === v.type}
            <li>
              <button
                type="button"
                class="item"
                class:current
                aria-current={current ? "true" : undefined}
                title={v.blurb}
                onclick={() => {
                  if (!current) doc.openModel(v.type);
                }}
              >
                <LibraryThumb view={v} />
                <span class="text">
                  <span class="title">{v.title}</span>
                  <span class="blurb">{v.blurb}</span>
                </span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="empty">No models match “{query}”.</p>
      {/each}
    {:else}
      <p class="intro">Short investigations: predict, experiment, measure, explain.</p>
      <ul>
        {#each labs as lab (lab.id)}
          {@const v = viewByType.get(lab.model)}
          <li>
            <button type="button" class="item" onclick={() => onOpenLab(lab)}>
              {#if v}<LibraryThumb view={v} />{/if}
              <span class="text">
                <span class="title">{lab.title}</span>
                <span class="blurb">{lab.summary}</span>
              </span>
              <span class="go"><Icons name="chevron-right" size={11} /></span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</nav>

<style>
  .library {
    height: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--bg-chrome);
  }
  .head {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 10px 8px;
  }
  .head .seg {
    width: 100%;
  }
  .head .seg-item {
    flex: 1;
  }
  .search {
    width: 100%;
    height: 24px;
    font-size: var(--text-xs);
  }
  .list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0 6px 12px;
  }
  .group {
    margin: 10px 6px 4px;
    font-size: var(--text-2xs);
    font-weight: 600;
    color: var(--text-muted);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .item {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 10px;
    padding: 5px 6px;
    text-align: left;
    white-space: normal;
    border-radius: var(--radius-md);
    border: none;
  }
  @media (hover: hover) {
    .item:hover:not(.current) {
      background: var(--bg-hover);
    }
  }
  .item.current {
    background: var(--bg-active);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .title {
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--text-primary);
    line-height: 1.25;
  }
  .blurb {
    font-size: var(--text-2xs);
    line-height: 1.35;
    color: var(--text-secondary);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .go {
    color: var(--text-muted);
    display: inline-flex;
  }
  .intro,
  .empty {
    margin: 6px 6px 8px;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
</style>
