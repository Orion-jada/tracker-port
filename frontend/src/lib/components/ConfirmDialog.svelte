<script lang="ts">
  import { workspace } from "../state/store.svelte";

  let dialogEl: HTMLDialogElement | null = null;

  $effect(() => {
    const prompt = workspace.closePrompt;
    if (!dialogEl) return;
    if (prompt && !dialogEl.open) {
      dialogEl.showModal();
    } else if (!prompt && dialogEl.open) {
      dialogEl.close();
    }
  });

  function handleClose() {
    if (!dialogEl) return;
    const val = dialogEl.returnValue;
    dialogEl.returnValue = "";
    const prompt = workspace.closePrompt;
    if (!prompt) return;
    if (val === "save") prompt.resolve("save");
    else if (val === "discard") prompt.resolve("discard");
    else prompt.resolve("cancel");
  }

  function handleCancel(e: Event) {
    e.preventDefault();
    workspace.closePrompt?.resolve("cancel");
  }
</script>

<!-- Native modal <dialog> following Modern Web Guidance: no role/aria-modal, autofocus on safe Cancel -->
<dialog
  bind:this={dialogEl}
  aria-labelledby="confirm-dialog-title"
  aria-describedby="confirm-dialog-desc"
  onclose={handleClose}
  oncancel={handleCancel}
>
  {#if workspace.closePrompt}
    <div class="alert">
      <svg class="glyph" width="28" height="28" viewBox="0 0 18 18" fill="none" aria-hidden="true">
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

      <h1 id="confirm-dialog-title">{workspace.closePrompt.title}</h1>
      <p id="confirm-dialog-desc">{workspace.closePrompt.message}</p>

      <form method="dialog" class="actions">
        <button type="submit" value="discard" class="btn discard">Don't Save</button>
        <!-- svelte-ignore a11y_autofocus -->
        <button type="submit" value="cancel" class="btn" autofocus>Cancel</button>
        <button type="submit" value="save" class="btn btn-primary">Save</button>
      </form>
    </div>
  {/if}
</dialog>

<style>
  dialog[open] {
    display: block;
  }

  dialog {
    width: 340px;
  }

  .alert {
    padding: 20px;
    display: flex;
    flex-direction: column;
  }

  .glyph {
    color: var(--text-primary);
    margin-bottom: 14px;
  }

  h1 {
    margin: 0;
    font-size: var(--text-md);
    line-height: 1.3;
    font-weight: 600;
    color: var(--text-primary);
  }

  p {
    margin: 6px 0 0;
    font-size: var(--text-sm);
    line-height: 1.45;
    color: var(--text-secondary);
  }

  .actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 20px;
  }

  .discard {
    margin-right: auto;
  }

  .actions .btn {
    min-width: 68px;
  }
</style>
