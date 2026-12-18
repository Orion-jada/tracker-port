<script lang="ts">
  import type { EqTok } from "../../sim/models/types";
  import Self from "./EqTokens.svelte";

  interface Props {
    toks: EqTok[];
  }
  let { toks }: Props = $props();

  function num(v: number | null | undefined, d = 2): string {
    if (v === null || v === undefined || !Number.isFinite(v)) return "—";
    const a = Math.abs(v);
    let s = a !== 0 && (a < 1e-3 || a >= 1e5) ? v.toExponential(2) : v.toFixed(d);
    s = s.replace(/e([+-])(\d+)/, (_m, sign: string, e: string) => `×10${sign === "-" ? "⁻" : ""}${[...e].map((c) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(c)]).join("")}`);
    return s.replace("-", "−");
  }
</script>

{#each toks as t, i (i)}
  {#if t.k === "v"}
    <span class="v" class:vec={t.vec}>{t.s}{#if t.sub}<sub>{t.sub}</sub>{/if}</span>
  {:else if t.k === "n"}
    {@const s = num(t.v, t.d)}
    <span class="n">{t.paren && (s.startsWith("−") || s.includes("×")) ? `(${s})` : s}</span>
  {:else if t.k === "o"}
    <span class="o" class:rel={t.s === "=" || t.s === "≈" || t.s === "<" || t.s === ">"} class:word={/^[a-z]{2,}/i.test(t.s)}>{t.s}</span>
  {:else if t.k === "u"}
    <span class="u">{t.s}</span>
  {:else if t.k === "f"}
    <span class="frac"><span class="num"><Self toks={t.num} /></span><span class="den"><Self toks={t.den} /></span></span>
  {:else if t.k === "sqrt"}
    <span class="sqrt"><span class="rad">√</span><span class="under"><Self toks={t.body} /></span></span>
  {:else if t.k === "sup"}
    <span class="sup-wrap"><Self toks={t.body} /><sup>{t.sup}</sup></span>
  {/if}
{/each}

<style>
  .v {
    font-family: var(--font-math);
    font-style: italic;
    font-size: 1.08em;
  }
  .v sub {
    font-size: 0.68em;
    vertical-align: -0.3em;
    line-height: 0;
    margin-left: 0.5px;
  }
  .n {
    font-variant-numeric: tabular-nums;
  }
  .o {
    margin: 0 0.12em;
  }
  .o.rel {
    margin: 0 0.35em;
  }
  .o.word {
    font-family: var(--font-math);
    font-style: normal;
    margin: 0 0.18em 0 0.1em;
  }
  .u {
    margin-left: 0.25em;
    color: var(--text-secondary);
    font-size: 0.92em;
  }
  .frac {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    vertical-align: middle;
    margin: 0 0.15em;
    line-height: 1.15;
  }
  .frac .num {
    padding: 0 0.2em 1px;
    border-bottom: 1px solid currentColor;
  }
  .frac .den {
    padding: 1px 0.2em 0;
  }
  .sqrt {
    display: inline-flex;
    align-items: baseline;
  }
  .rad {
    font-size: 1.1em;
  }
  .under {
    border-top: 1px solid currentColor;
    padding: 0 0.15em;
  }
  sup {
    font-size: 0.68em;
    vertical-align: 0.55em;
    line-height: 0;
  }
</style>
