<script lang="ts">
  /** Goodness of fit, as Rust computed it: residual = measured − model. */
  import type { CompareDoc } from "../../compare/compareDoc.svelte";
  import { STAT_ROWS } from "../../compare/quantities";
  import type { MetricFitStats } from "../../sim/types";
  import MathSym from "../sim/MathSym.svelte";

  interface Props {
    cmp: CompareDoc;
  }
  let { cmp }: Props = $props();

  const rows = $derived.by(() => {
    const st = cmp.comparison?.stats;
    if (!st) return [];
    return STAT_ROWS.flatMap((r) => {
      const s = st[r.key] as MetricFitStats | null | undefined;
      return s && s.count > 0 ? [{ ...r, s, unit: r.unit ?? s.unit, factor: r.factor ?? 1 }] : [];
    });
  });
  const showChi = $derived(rows.some((r) => r.s.reduced_chi_squared !== null));

  function num(v: number | null | undefined, factor = 1): string {
    if (v === null || v === undefined || !Number.isFinite(v)) return "—";
    const x = v * factor;
    const a = Math.abs(x);
    if (a === 0) return "0";
    if (a >= 1000 || a < 0.001) return x.toExponential(2).replace("e", "×10^").replace(/\^([+-]?)(\d+)/, (_m, s: string, d: string) => `${s === "-" ? "⁻" : ""}${toSup(d)}`);
    return x.toPrecision(3).replace("-", "−");
  }
  function toSup(d: string): string {
    const map: Record<string, string> = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹" };
    return d.replace(/^0+(?=\d)/, "").split("").map((c) => map[c] ?? c).join("");
  }
  function r2(v: number | null): string {
    return v === null || !Number.isFinite(v) ? "—" : v.toFixed(4);
  }

  const frames = $derived(cmp.comparison ? cmp.comparison.samples.length : 0);
  const span = $derived.by(() => {
    const s = cmp.comparison?.samples;
    if (!s?.length) return null;
    return { t0: s[0]!.t_s, t1: s[s.length - 1]!.t_s };
  });

  let sigmaText = $state("");
  $effect(() => {
    sigmaText = cmp.positionSigmaM === null ? "" : String(+(cmp.positionSigmaM * 1000).toFixed(3));
  });
  function commitSigma() {
    const t = sigmaText.trim();
    if (t === "") return cmp.setUncertainty(null);
    const v = Number(t.replace("−", "-"));
    if (Number.isFinite(v) && v > 0) cmp.setUncertainty(v / 1000);
    else sigmaText = cmp.positionSigmaM === null ? "" : String(cmp.positionSigmaM * 1000);
  }
</script>

<section class="stats" aria-label="Goodness of fit">
  <header>
    <h2>Fit to measurements</h2>
    {#if span}
      <span class="meta num">{frames} frames · <MathSym sym={{ base: "t" }} /> {span.t0.toFixed(3)}–{span.t1.toFixed(3)} s</span>
    {/if}
  </header>
  {#if rows.length}
    <div class="scroll">
      <table>
        <thead>
          <tr>
            <th scope="col" class="q">Quantity</th>
            <th scope="col" title="Root-mean-square residual">RMS</th>
            <th scope="col" title="Mean residual (measured − model)">Bias</th>
            <th scope="col" title="Largest absolute residual">Max</th>
            <th scope="col" title="Coefficient of determination"><MathSym sym={{ base: "R" }} />²</th>
            {#if showChi}<th scope="col" title="Reduced chi-squared, from the position uncertainty"><MathSym sym={{ base: "χ" }} />²<sub>ν</sub></th>{/if}
          </tr>
        </thead>
        <tbody>
          {#each rows as r (r.key)}
            <tr>
              <th scope="row" class="q" title={r.title}>
                <span class="title">{r.title}</span>
                <MathSym sym={r.sym} />
                <span class="unit">{r.unit}</span>
              </th>
              <td class="num">{num(r.s.rms, r.factor)}</td>
              <td class="num">{num(r.s.bias, r.factor)}</td>
              <td class="num">{num(r.s.max_abs_error, r.factor)}</td>
              <td class="num" class:good={r.s.r_squared !== null && r.s.r_squared >= 0.99} class:poor={r.s.r_squared !== null && r.s.r_squared < 0.9}>{r2(r.s.r_squared)}</td>
              {#if showChi}<td class="num">{num(r.s.reduced_chi_squared)}</td>{/if}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    <p class="empty">{cmp.status === "error" ? "No statistics: the comparison did not run." : "Statistics appear once the model is compared."}</p>
  {/if}
  <footer>
    <label class="sigma">
      <span><span class="sigma-word">Position uncertainty</span><MathSym sym={{ base: "σ" }} /></span>
      <input
        class="num"
        type="text"
        inputmode="decimal"
        placeholder="none"
        aria-label="Position uncertainty in millimeters, for chi-squared"
        bind:value={sigmaText}
        onkeydown={(e) => {
          if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
        }}
        onblur={commitSigma}
      />
      <span class="unit">mm</span>
    </label>
    <span class="hint">Residual = measured − model</span>
  </footer>
</section>

<style>
  .stats {
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--bg-surface);
    container-type: inline-size;
  }
  /* Narrow: symbols carry the meaning; every number stays */
  @container (max-width: 430px) {
    tbody th .title,
    .sigma-word,
    .hint {
      display: none;
    }
    table {
      font-size: var(--text-2xs);
    }
    th,
    td {
      padding-inline: 5px;
    }
  }
  header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 10px 4px;
  }
  h2 {
    margin: 0;
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--text-primary);
  }
  .meta {
    font-size: var(--text-2xs);
    color: var(--text-muted);
  }
  .scroll {
    overflow: auto;
    min-height: 0;
    flex: 1;
    -webkit-user-select: text;
    user-select: text;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--text-xs);
  }
  th,
  td {
    padding: 3px 10px;
    text-align: right;
    white-space: nowrap;
  }
  thead th {
    position: sticky;
    top: 0;
    background: var(--bg-surface);
    font-weight: 500;
    color: var(--text-muted);
    border-bottom: 1px solid var(--border);
  }
  .q {
    text-align: left;
    font-weight: 400;
  }
  tbody th .title {
    color: var(--text-secondary);
    margin-right: 4px;
  }
  .unit {
    margin-left: 3px;
    color: var(--text-muted);
    font-size: var(--text-2xs);
  }
  td {
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
  }
  td.good {
    color: var(--status-ok);
  }
  td.poor {
    color: var(--status-warn);
  }
  tbody tr:hover {
    background: var(--bg-hover);
  }
  .empty {
    margin: 0;
    padding: 10px;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 6px 10px 8px;
    border-top: 1px solid var(--border);
  }
  .sigma {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  .sigma-word {
    margin-right: 0.3em;
  }
  .sigma input {
    width: 56px;
    height: 22px;
    text-align: right;
    font-size: var(--text-xs);
  }
  .hint {
    font-size: var(--text-2xs);
    color: var(--text-muted);
  }
</style>
