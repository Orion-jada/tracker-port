<script lang="ts">
  import { workspace } from "../state/store.svelte";
  import Icons from "./Icons.svelte";
</script>

<!-- Always present in DOM for reliable screen-reader status announcements -->
<p class="sr-only" role="status">{workspace.statusAnnouncement}</p>

{#if workspace.toasts.length > 0}
  <div class="toast-stack" aria-live="polite">
    {#each workspace.toasts as t (t.id)}
      <div class="toast {t.kind}">
        <span class="toast-icon" aria-hidden="true">
          {#if t.kind === "success"}
            <Icons name="check" size={14} />
          {:else if t.kind === "warning"}
            <Icons name="alert" size={14} />
          {:else if t.kind === "error"}
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <circle cx="8" cy="8" r="6" />
              <path d="M8 4.9v3.6M8 11.1v.1" />
            </svg>
          {:else}
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <circle cx="8" cy="8" r="6" />
              <path d="M8 7.4v3.8M8 4.9v.1" />
            </svg>
          {/if}
        </span>
        <span class="toast-text">{t.text}</span>
        <button
          type="button"
          class="btn-ghost icon-btn dismiss"
          aria-label="Dismiss message"
          onclick={() => workspace.dismissToast(t.id)}
        >
          <Icons name="close" size={10} />
        </button>
      </div>
    {/each}
  </div>
{/if}

<style>
  /*
   * Bottom-centre of the stage pane, 12px above the timeline; newest toast nearest
   * the bottom. App.svelte sets --stage-x / --stage-w / --stage-bottom-inset on the
   * shell while a document is open; without one the fallbacks centre the stack in
   * the window near its bottom edge.
   */
  .toast-stack {
    position: fixed;
    bottom: calc(var(--stage-bottom-inset, 12px) + 12px);
    left: calc(var(--stage-x, 0px) + var(--stage-w, 100%) / 2);
    transform: translateX(-50%);
    z-index: 80;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    width: max-content;
    max-width: min(440px, calc(var(--stage-w, 100vw) - 32px));
    pointer-events: none;
  }

  .toast {
    pointer-events: auto;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    min-height: 32px;
    padding: 7px 6px 7px 10px;
    border-radius: 8px;
    background: var(--bg-menu);
    box-shadow: var(--shadow-popover);
    backdrop-filter: blur(24px) saturate(1.6);
    -webkit-backdrop-filter: blur(24px) saturate(1.6);
    font-size: var(--text-sm);
    color: var(--text-primary);
  }

  @media (prefers-reduced-motion: no-preference) {
    .toast {
      animation: toast-in 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
    }
  }

  @keyframes toast-in {
    from {
      opacity: 0;
      transform: translateY(4px) scale(0.98);
    }
  }

  .toast-icon {
    display: inline-flex;
    flex-shrink: 0;
    margin-top: 2px;
    color: var(--text-secondary);
  }

  .toast.success .toast-icon {
    color: var(--status-ok);
  }

  .toast.warning .toast-icon {
    color: var(--status-warn);
  }

  .toast.error .toast-icon {
    color: var(--status-err);
  }

  .toast-text {
    flex: 1;
    min-width: 0;
    padding-top: 1px;
    line-height: 1.38;
    -webkit-user-select: text;
    user-select: text;
  }

  .dismiss {
    width: 18px;
    min-width: 18px;
    height: 18px;
    color: var(--text-muted);
    flex-shrink: 0;
    border-radius: var(--radius-xs);
  }
</style>
