<script lang="ts">
  import { nearestIndex } from "../../sim/timeline";
  import { QUANTITY_BY_ID, type QuantityId, type SimQuantity } from "../../sim/quantities";
  import { readSceneTheme } from "../../sim/scene/theme";
  import type { SimDocument } from "../../sim/simDoc.svelte";
  import type { CircuitSample } from "../../sim/types";
  import { theme } from "../../state/theme.svelte";
  import EquationList from "./EquationList.svelte";
  import MathSym from "./MathSym.svelte";

  interface Props {
    doc: SimDocument;
  }
  let { doc }: Props = $props();

  type Tab = "values" | "energy" | "equations";
  let tab = $state<Tab>("values");
  let lastRequest = 0;
  $effect(() => {
    const r = doc.readoutRequest;
    if (r && r.n !== lastRequest) {
      lastRequest = r.n;
      tab = r.tab;
    }
  });
  const th = $derived((void theme.revision, readSceneTheme()));
  const body = $derived(Math.max(0, Math.min(doc.bodies.length - 1, doc.selectedBody)));
  const sample = $derived(doc.sampleAt(body));
  const system = $derived(doc.systemAt());
  const circuitTimes = $derived.by(() => {
    const c = doc.result?.circuit;
    return c ? Float64Array.from(c, (s) => s.t_s) : null;
  });
  const circuit = $derived.by((): CircuitSample | null => {
    const c = doc.result?.circuit;
    if (!c || !c.length || !circuitTimes) return null;
    return c[nearestIndex(circuitTimes, doc.t)] ?? null;
  });
  const multi = $derived(doc.bodies.length > 1);

  function value(q: SimQuantity): number | null {
    if (q.body && sample) return q.body(sample);
    if (q.system && system) return q.system(system);
    if (q.circuit && circuit) return q.circuit(circuit);
    return null;
  }

  function fmt(v: number | null, digits = 4): string {
    if (v === null || !Number.isFinite(v)) return "—";
    const a = Math.abs(v);
    let s = a !== 0 && (a < 1e-3 || a >= 1e6) ? v.toExponential(2) : v.toPrecision(digits);
    if (!s.includes("e") && s.includes(".")) {
      const [i, f = ""] = s.split(".");
      const keep = Math.max(0, digits - (i!.replace("-", "").replace(/^0$/, "").length || 0));
      s = keep > 0 ? `${i}.${f.slice(0, keep).padEnd(Math.min(keep, f.length), "0")}` : i!;
    }
    s = s.replace(/e([+-])(\d+)/, (_m, sign: string, e: string) => `×10${sign === "-" ? "⁻" : ""}${[...e].map((c) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(c)]).join("")}`);
    return s.replace("-", "−");
  }

  const readouts = $derived(doc.view.readouts(doc.config.model).map((id) => QUANTITY_BY_ID[id]));
  const systemReadouts = $derived(multi ? (["sys_px", "sys_K", "sys_E"] as QuantityId[]).map((id) => QUANTITY_BY_ID[id]) : []);

  /* Energy bars ---------------------------------------------------------- */
  interface Bar {
    id: string;
    sym: { base: string; sub?: string };
    label: string;
    value: number | null;
    color: string;
  }
  const energySource = $derived(circuit ? "circuit" : multi ? "system" : "body");
  const bars = $derived.by((): Bar[] => {
    if (energySource === "circuit") {
      return [
        { id: "uc", sym: { base: "U", sub: "C" }, label: "Capacitor", value: circuit?.capacitor_energy_j ?? null, color: th.vector.gravity },
        { id: "ul", sym: { base: "U", sub: "L" }, label: "Inductor", value: circuit?.inductor_energy_j ?? null, color: th.vector.magnetic },
        { id: "u", sym: { base: "U" }, label: "Stored", value: circuit?.total_stored_energy_j ?? null, color: th.ink },
      ];
    }
    const src = energySource === "system" ? system : null;
    const K = src ? src.kinetic_j : (sample?.kinetic_j ?? null);
    const U = src ? src.potential_j : (sample?.potential_j ?? null);
    const E = src ? src.total_energy_j : (sample?.total_energy_j ?? null);
    const Q = system?.dissipated_energy_j ?? null;
    const out: Bar[] = [
      { id: "k", sym: { base: "K" }, label: "Kinetic", value: K, color: th.vector.velocity },
      { id: "u", sym: { base: "U" }, label: "Potential", value: U, color: th.vector.gravity },
    ];
    if (maxQ > 1e-12) out.push({ id: "q", sym: { base: "E", sub: "th" }, label: "Dissipated", value: Q, color: th.vector.friction });
    out.push({ id: "e", sym: { base: "E" }, label: maxQ > 1e-12 ? "Mechanical" : "Total", value: E, color: th.ink });
    return out;
  });
  // A stable scale over the whole run, so bars move but the axis does not
  const maxQ = $derived.by(() => {
    let m = 0;
    for (const s of doc.result?.system ?? []) m = Math.max(m, Math.abs(s.dissipated_energy_j ?? 0));
    return m;
  });
  const scale = $derived.by(() => {
    let lo = 0;
    let hi = 0;
    const r = doc.result;
    if (!r) return { lo: 0, hi: 1 };
    if (energySource === "circuit") {
      for (const s of r.circuit ?? []) hi = Math.max(hi, s.capacitor_energy_j, s.inductor_energy_j, s.total_stored_energy_j);
    } else if (energySource === "system") {
      for (const s of r.system) {
        hi = Math.max(hi, s.kinetic_j, s.potential_j, s.total_energy_j, s.dissipated_energy_j ?? 0);
        lo = Math.min(lo, s.potential_j, s.total_energy_j);
      }
    } else {
      for (const s of r.bodies[body]?.samples ?? []) {
        hi = Math.max(hi, s.kinetic_j, s.potential_j, s.total_energy_j);
        lo = Math.min(lo, s.potential_j, s.total_energy_j);
      }
      for (const s of r.system) hi = Math.max(hi, s.dissipated_energy_j ?? 0);
    }
    if (hi - lo < 1e-12) hi = lo + 1;
    return { lo: lo * 1.05, hi: hi * 1.05 };
  });
  const zeroPct = $derived((-scale.lo / (scale.hi - scale.lo)) * 100);
  function barStyle(v: number | null): string {
    if (v === null || !Number.isFinite(v)) return "display:none";
    const pct = (Math.abs(v) / (scale.hi - scale.lo)) * 100;
    return v >= 0 ? `left:${zeroPct}%;width:${pct}%` : `left:${zeroPct - pct}%;width:${pct}%`;
  }

  const momentum = $derived.by(() => {
    if (circuit) return null;
    const rows: { label: string; sym: { base: string; sub?: string }; x: number | null; y: number | null }[] = [];
    if (sample) rows.push({ label: doc.bodies[body]?.name ?? "Object", sym: { base: "p" }, x: sample.momentum_kg_m_s.x, y: sample.momentum_kg_m_s.y });
    if (multi && system) rows.push({ label: "System", sym: { base: "p", sub: "total" }, x: system.total_momentum_kg_m_s.x, y: system.total_momentum_kg_m_s.y });
    return rows;
  });

  const equations = $derived(
    doc.view.equations({
      model: doc.config.model,
      config: doc.config,
      result: doc.result,
      sample,
      samples: doc.bodies.map((b) => doc.sampleAt(b.index)),
      system,
      metrics: doc.result?.diagnostics.derived_metrics ?? {},
      bodyIndex: body,
      t: doc.t,
    })
  );
</script>

<aside class="readouts" aria-label="Values at the playhead">
  <div class="tabs" role="tablist" aria-label="Readouts">
    <button type="button" role="tab" class="tab-item" aria-selected={tab === "values"} onclick={() => (tab = "values")}>Values</button>
    <button type="button" role="tab" class="tab-item" aria-selected={tab === "energy"} onclick={() => (tab = "energy")}>Energy</button>
    <button type="button" role="tab" class="tab-item" aria-selected={tab === "equations"} onclick={() => (tab = "equations")}>Equations</button>
  </div>
  <div class="body" role="tabpanel">
    {#if tab === "values"}
      {#if multi}
        <p class="sub">{doc.bodies[body]?.name}</p>
      {/if}
      <table class="vals">
        <tbody>
          {#each readouts as q (q.id)}
            <tr>
              <th scope="row" title={q.title}><MathSym sym={q.sym} /></th>
              <td class="num">{fmt(value(q))}</td>
              <td class="unit">{q.unit}</td>
            </tr>
          {/each}
        </tbody>
      </table>
      {#if systemReadouts.length}
        <p class="sub">System</p>
        <table class="vals">
          <tbody>
            {#each systemReadouts as q (q.id)}
              <tr>
                <th scope="row" title={q.title}><MathSym sym={q.sym} /><span class="tag">total</span></th>
                <td class="num">{fmt(value(q))}</td>
                <td class="unit">{q.unit}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    {:else if tab === "energy"}
      <p class="sub">{energySource === "system" ? "All objects" : energySource === "circuit" ? "Circuit" : doc.bodies[body]?.name}</p>
      <div class="bars" role="list">
        {#each bars as b (b.id)}
          <div class="bar-row" role="listitem">
            <span class="bar-sym" title={b.label}><MathSym sym={b.sym} /></span>
            <span class="track">
              <span class="zero" style={`left:${zeroPct}%`}></span>
              <span class="fill" style={`${barStyle(b.value)};background:${b.color}`}></span>
            </span>
            <span class="bar-val num">{fmt(b.value, 3)}</span>
            <span class="unit">J</span>
          </div>
        {/each}
      </div>
      {#if momentum && momentum.length}
        <p class="sub">Momentum</p>
        <table class="vals">
          <tbody>
            {#each momentum as m (m.label)}
              <tr>
                <th scope="row"><MathSym sym={{ base: m.sym.base, sub: m.sym.sub ? `${m.sym.sub},x` : "x" }} /></th>
                <td class="num">{fmt(m.x)}</td>
                <td class="unit">kg·m/s</td>
              </tr>
              {#if doc.view.axis === "free" || doc.config.model.type === "projectile"}
                <tr>
                  <th scope="row"><MathSym sym={{ base: m.sym.base, sub: m.sym.sub ? `${m.sym.sub},y` : "y" }} /></th>
                  <td class="num">{fmt(m.y)}</td>
                  <td class="unit">kg·m/s</td>
                </tr>
              {/if}
            {/each}
          </tbody>
        </table>
      {/if}
    {:else}
      <EquationList lines={equations} />
      <p class="foot">Values substituted from this run; results computed by the physics engine.</p>
    {/if}
  </div>
</aside>

<style>
  .readouts {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--bg-surface);
  }
  .tabs {
    display: flex;
    gap: 2px;
    padding: 4px 8px;
    height: 30px;
    flex-shrink: 0;
    align-items: center;
  }
  .tab-item {
    height: 22px;
    padding: 0 8px;
    font-size: var(--text-xs);
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 4px 12px 12px;
    -webkit-user-select: text;
    user-select: text;
  }
  .sub {
    margin: 8px 0 4px;
    font-size: var(--text-2xs);
    font-weight: 600;
    color: var(--text-muted);
  }
  .sub:first-child {
    margin-top: 2px;
  }
  .vals {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--text-sm);
  }
  .vals th {
    text-align: left;
    font-weight: 400;
    font-size: 13.5px;
    color: var(--text-primary);
    padding: 2px 0;
    white-space: nowrap;
  }
  .tag {
    margin-left: 4px;
    font-family: var(--font-sans);
    font-size: var(--text-2xs);
    color: var(--text-muted);
  }
  .vals td.num {
    text-align: right;
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
    padding: 2px 6px 2px 8px;
  }
  .unit {
    width: 1%;
    white-space: nowrap;
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .bars {
    display: flex;
    flex-direction: column;
    gap: 7px;
    margin-bottom: 4px;
  }
  .bar-row {
    display: grid;
    grid-template-columns: 26px 1fr 58px auto;
    align-items: center;
    gap: 8px;
  }
  .bar-sym {
    font-size: 13.5px;
  }
  .track {
    position: relative;
    height: 10px;
    border-radius: 2px;
    background: var(--bg-subtle);
    overflow: hidden;
  }
  .zero {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1px;
    background: var(--border-strong);
  }
  .fill {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 2px;
  }
  .bar-val {
    text-align: right;
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
  }
  .foot {
    margin: 14px 0 0;
    font-size: var(--text-2xs);
    color: var(--text-muted);
  }
</style>
