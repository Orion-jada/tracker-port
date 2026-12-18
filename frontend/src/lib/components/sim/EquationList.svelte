<script lang="ts">
  import type { EquationLine } from "../../sim/models/types";
  import EqTokens from "./EqTokens.svelte";

  interface Props {
    lines: EquationLine[];
  }
  let { lines }: Props = $props();

  function fmt(v: number | null | undefined, digits = 4): string {
    if (v === null || v === undefined || !Number.isFinite(v)) return "—";
    const a = Math.abs(v);
    let s = a !== 0 && (a < 1e-3 || a >= 1e6) ? v.toExponential(Math.max(1, digits - 2)) : v.toPrecision(digits);
    if (!s.includes("e") && s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
    s = s.replace(/e([+-])(\d+)/, (_m, sign: string, e: string) => `×10${sign === "-" ? "⁻" : ""}${[...e].map((c) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(c)]).join("")}`);
    return s.replace("-", "−");
  }
</script>

<ol class="eqs">
  {#each lines as line, i (i)}
    <li>
      <p class="caption">{line.caption}</p>
      {#if line.symbolic.length}
        <p class="eq symbolic"><EqTokens toks={line.symbolic} /></p>
      {/if}
      {#if line.substituted?.length || line.result}
        <p class="eq substituted">
          {#if line.substituted?.length}
            <span class="eq-eq">=</span><EqTokens toks={line.substituted} />
          {/if}
          {#if line.result}
            <span class="eq-eq">=</span><span class="result"><span class="rv">{fmt(line.result.value, line.result.digits ?? 4)}</span>{#if line.result.unit}<span class="ru">{line.result.unit}</span>{/if}</span>
          {/if}
        </p>
      {/if}
    </li>
  {/each}
</ol>

<style>
  .eqs {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  li {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .caption {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .eq {
    margin: 0;
    font-size: 14px;
    line-height: 1.6;
    color: var(--text-primary);
    overflow-x: auto;
    white-space: nowrap;
    scrollbar-width: none;
  }
  .substituted {
    color: var(--text-secondary);
    padding-left: 0.6em;
  }
  .eq-eq {
    margin: 0 0.35em 0 0;
  }
  .substituted :global(.eq-eq ~ .eq-eq) {
    margin-left: 0.35em;
  }
  .result {
    color: var(--text-primary);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .ru {
    margin-left: 0.25em;
    font-weight: 400;
    color: var(--text-secondary);
    font-size: 0.92em;
  }
</style>
