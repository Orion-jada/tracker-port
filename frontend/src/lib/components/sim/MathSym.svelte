<script lang="ts">
  import type { Sym } from "../../sim/quantities";

  interface Props {
    sym: Sym;
    vector?: boolean;
  }
  let { sym, vector = false }: Props = $props();
</script>

<span class="sym"><span class="base"
    >{#if vector}<svg class="arrow" viewBox="0 0 10 4" preserveAspectRatio="none" aria-hidden="true"
        ><path d="M0.4 2h8.8M7.3 0.6 9.2 2 7.3 3.4" /></svg
      >{/if}{sym.base}</span
  >{#if sym.sub}<sub>{sym.sub}</sub>{/if}</span>

<style>
  .sym {
    font-family: var(--font-math);
    font-style: italic;
    font-weight: 400;
    white-space: nowrap;
  }
  .base {
    position: relative;
    font-size: 1.08em;
  }
  sub {
    font-size: 0.72em;
    vertical-align: -0.28em;
    line-height: 0;
    margin-left: 0.5px;
  }
  .arrow {
    position: absolute;
    left: 0.08em;
    right: -0.02em;
    top: -0.2em;
    width: calc(100% - 0.06em);
    height: 0.34em;
    overflow: visible;
    fill: none;
    stroke: currentColor;
    stroke-width: 0.9;
    stroke-linecap: round;
    stroke-linejoin: round;
    vector-effect: non-scaling-stroke;
  }
</style>
