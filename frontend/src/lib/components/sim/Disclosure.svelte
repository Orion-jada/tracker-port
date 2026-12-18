<script lang="ts">
  import type { Snippet } from "svelte";
  import Icons from "../Icons.svelte";

  interface Props {
    title: string;
    open?: boolean;
    trailing?: Snippet;
    children: Snippet;
  }
  let { title, open = $bindable(true), trailing, children }: Props = $props();
  const id = `disc-${Math.random().toString(36).slice(2, 8)}`;
</script>

<section class="disclosure" class:open>
  <header>
    <button type="button" class="toggle" aria-expanded={open} aria-controls={id} onclick={() => (open = !open)}>
      <span class="chev"><Icons name="chevron-right" size={10} /></span>
      <span class="title">{title}</span>
    </button>
    {#if trailing}<div class="trailing">{@render trailing()}</div>{/if}
  </header>
  {#if open}
    <div class="body" {id}>{@render children()}</div>
  {/if}
</section>

<style>
  .disclosure {
    border-top: 1px solid var(--border);
  }
  header {
    display: flex;
    align-items: center;
    height: 30px;
    padding: 0 8px 0 6px;
  }
  .toggle {
    flex: 1;
    min-width: 0;
    height: 24px;
    justify-content: flex-start;
    gap: 4px;
    padding: 0 4px 0 2px;
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--text-secondary);
    border: none;
  }
  @media (hover: hover) {
    .toggle:hover {
      color: var(--text-primary);
    }
  }
  .chev {
    display: inline-flex;
    color: var(--text-muted);
  }
  .open .chev {
    transform: rotate(90deg);
  }
  @media (prefers-reduced-motion: no-preference) {
    .chev {
      transition: transform 120ms ease;
    }
  }
  .trailing {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .body {
    padding: 0 12px 12px;
    display: flex;
    flex-direction: column;
    gap: 9px;
  }
</style>
