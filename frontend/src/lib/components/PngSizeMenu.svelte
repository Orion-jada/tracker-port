<script lang="ts">
  /** Pixel size of saved and copied graph images: a group inside an export menu. */
  import { PNG_WIDTHS, pngSizeLabel } from "../plots/pngSize";
  import { prefs } from "../state/prefs.svelte";
</script>

<div role="group" aria-label="Image size">
  <div class="menu-label" aria-hidden="true">Image size in pixels</div>
  {#each PNG_WIDTHS as width (width)}
    <button
      type="button"
      role="menuitemradio"
      aria-checked={prefs.pngWidth === width}
      class="menu-item"
      onclick={() => prefs.setPngWidth(width)}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        {#if prefs.pngWidth === width}
          <path
            d="M3.5 8.5 6.5 11.5 12.5 4.5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        {/if}
      </svg>
      <span class="num">{pngSizeLabel(width)}</span>
    </button>
  {/each}
</div>
