<script lang="ts">
  /** The motions found by the automatic fit, one row per stretch. Click a row to go there. */
  import { factParts, jumpText, MOTION_LABELS, segmentFacts, type ObjectAutoFit } from "../plots/autoFit";
  import { formatSig } from "../measure/uncertaintyFormat";
  import { formatNum } from "../utils/format";

  interface Props {
    fits: { fit: ObjectAutoFit; color: string }[];
    onSeek: (frame: number) => void;
  }

  let { fits, onSeek }: Props = $props();
</script>

{#snippet typeset(text: string)}
  {#each factParts(text) as part, i (i)}{#if part.sub}<span class="math">{part.text}</span><sub>{part.sub}</sub
      >{:else}{part.text}{/if}{/each}
{/snippet}

<div class="fits">
  {#each fits as { fit: object, color } (object.key)}
    <section aria-label="Automatic fit of {object.label}">
      <header>
        <span class="dot" style:background={color} aria-hidden="true"></span>
        <span class="name">{object.label}</span>
        <span class="stats num">
          RMS {formatSig(object.fit.rms)}
          {object.fit.unit}{#if object.fit.r_squared !== null}&nbsp;· R² {formatNum(object.fit.r_squared, 3)}{/if}
        </span>
      </header>
      <ol>
        {#each object.fit.segments as s (s.first)}
          {@const jump = jumpText(s)}
          <li>
            <button type="button" title="Go to frame {s.first}" onclick={() => onSeek(s.first)}>
              <span class="time num">{formatNum(s.start_s, 2)}–{formatNum(s.end_s, 2)} s</span>
              <span class="what">
                {#if jump}<span class="jump num">Sudden change {@render typeset(jump)}</span>{/if}
                {MOTION_LABELS[s.motion]}
                <span class="facts num">{@render typeset(segmentFacts(s))}</span>
              </span>
            </button>
          </li>
        {/each}
      </ol>
    </section>
  {/each}
</div>

<style>
  .fits {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(250px, 100%), 1fr));
    gap: 8px 20px;
    align-items: start;
  }

  header {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 6px;
    font-size: var(--text-xs);
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .name {
    font-weight: 600;
    color: var(--text-primary);
  }

  .stats {
    margin-left: auto;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  ol {
    margin: 3px 0 0;
    padding: 0;
    list-style: none;
  }

  button {
    width: 100%;
    height: auto;
    display: flex;
    align-items: baseline;
    justify-content: flex-start;
    gap: 10px;
    padding: 3px 4px;
    margin-left: -4px;
    border: none;
    border-radius: var(--radius-xs);
    background: none;
    text-align: left;
    white-space: normal;
    font-size: var(--text-xs);
    font-weight: 400;
    line-height: 16px;
    color: var(--text-primary);
  }

  @media (hover: hover) {
    button:hover:not(:disabled) {
      background: var(--bg-hover);
    }
  }

  .time {
    flex: 0 0 76px;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .what {
    min-width: 0;
  }

  .facts {
    margin-left: 4px;
    color: var(--text-secondary);
  }

  .jump {
    display: block;
    color: var(--text-secondary);
  }

  .math {
    font-size: 12.5px;
  }

  sub {
    font-size: 0.72em;
    line-height: 0;
    vertical-align: -0.25em;
  }
</style>
