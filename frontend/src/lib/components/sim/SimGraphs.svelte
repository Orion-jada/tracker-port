<script lang="ts">
  import { buildPlot, availableQuantities } from "../../sim/plot/series";
  import { graphInspector } from "../../plots/inspectorState.svelte";
  import { ENERGY_GRAPH, graph, QUANTITY_BY_ID, SYSTEM_ENERGY_GRAPH, type GraphSpec, type QuantityGroup, type QuantityId } from "../../sim/quantities";
  import { readSceneTheme } from "../../sim/scene/theme";
  import type { SimDocument } from "../../sim/simDoc.svelte";
  import { simPrefs } from "../../sim/simPrefs.svelte";
  import { theme } from "../../state/theme.svelte";
  import GraphInspectorModal from "../GraphInspectorModal.svelte";
  import Icons from "../Icons.svelte";
  import SimPlot from "./SimPlot.svelte";

  interface Props {
    doc: SimDocument;
  }
  let { doc }: Props = $props();

  let specs = $state<GraphSpec[]>([]);
  let specType = "";
  let hoverT = $state<number | null>(null);

  $effect(() => {
    const type = doc.config.model.type;
    if (type !== specType) {
      specType = type;
      specs = [...doc.view.graphs(doc.config.model)];
    }
  });

  let lastRequest = 0;
  $effect(() => {
    const r = doc.graphRequest;
    if (r && r.n !== lastRequest) {
      lastRequest = r.n;
      specs = [...r.specs];
    }
  });

  const th = $derived((void theme.revision, readSceneTheme()));
  const body = $derived(Math.max(0, Math.min(doc.bodies.length - 1, doc.selectedBody)));
  const available = $derived(availableQuantities(doc.result, body));
  const multi = $derived(doc.bodies.length > 1);

  const suggested = $derived.by(() => {
    const out: GraphSpec[] = [...doc.view.graphs(doc.config.model)];
    const add = (g: GraphSpec) => {
      if (!out.some((o) => o.id === g.id) && g.y.every((q) => available.includes(q))) out.push(g);
    };
    add(multi ? SYSTEM_ENERGY_GRAPH : ENERGY_GRAPH);
    if (available.includes("vx") && available.includes("vy")) add(graph(["vx", "vy"], "t", "Velocity components"));
    if (available.includes("x") && available.includes("y") && doc.view.axis === "free") add({ id: "x:y", title: "Path y(x)", x: "x", y: ["y"] });
    if (available.includes("x") && available.includes("vx") && (doc.view.axis === "x" || doc.config.model.type.includes("spring") || doc.config.model.type === "driven_oscillator")) add({ id: "x:vx", title: "Phase portrait vₓ(x)", x: "x", y: ["vx"] });
    return out;
  });

  const groups = $derived.by(() => {
    const map = new Map<QuantityGroup, QuantityId[]>();
    for (const id of available) {
      const g = QUANTITY_BY_ID[id].group;
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(id);
    }
    return [...map.entries()];
  });

  function choose(i: number, value: string) {
    const s = suggested.find((g) => g.id === value) ?? (value.startsWith("q:") ? graph(value.slice(2) as QuantityId) : null);
    if (!s) return;
    const next = [...specs];
    next[i] = s;
    specs = next;
  }

  const plots = $derived(
    specs.slice(0, simPrefs.graphCount).map((spec) => ({
      spec,
      built: buildPlot(spec, doc.result, doc.tracks, doc.bodies, body, th),
    }))
  );
  const events = $derived((doc.result?.diagnostics.events ?? []).map((e) => ({ t: e.t_s, label: e.description })));

  function openInspector(i: number, spec: GraphSpec) {
    if (!doc.result) return;
    graphInspector.open({ kind: "sim", paneIndex: i, specId: spec.id });
  }

  const inspectedSimPlot = $derived.by(() => {
    const t = graphInspector.target;
    if (!t || t.kind !== "sim") return null;
    const p = plots[t.paneIndex] ?? plots.find((item) => item.spec.id === t.specId) ?? null;
    return p ? { paneIndex: t.paneIndex, spec: p.spec } : null;
  });
</script>

<div class="graphs" class:single={simPrefs.graphCount === 1}>
  {#each plots as p, i (i)}
    <section class="pane" aria-label={`Graph ${i + 1}: ${p.spec.title}`}>
      <header>
        <select class="picker" aria-label={`Graph ${i + 1} quantity`} value={suggested.some((g) => g.id === p.spec.id) ? p.spec.id : `q:${p.spec.y[0]}`} onchange={(e) => choose(i, (e.currentTarget as HTMLSelectElement).value)}>
          <optgroup label="Suggested">
            {#each suggested as g (g.id)}
              <option value={g.id}>{g.title}</option>
            {/each}
          </optgroup>
          {#each groups as [name, ids] (name)}
            <optgroup label={name}>
              {#each ids as id (id)}
                <option value={`q:${id}`}>{QUANTITY_BY_ID[id].title}</option>
              {/each}
            </optgroup>
          {/each}
        </select>
        {#if multi && p.spec.y.length === 1 && QUANTITY_BY_ID[p.spec.y[0]!].body}
          <span class="note">all objects</span>
        {:else if multi && QUANTITY_BY_ID[p.spec.y[0]!].body}
          <span class="note">{doc.bodies[body]?.name}</span>
        {/if}
        <button
          type="button"
          class="btn-ghost icon-btn expand-btn"
          disabled={!doc.result}
          aria-label={`Expand ${p.spec.title} graph`}
          title="Expand graph (double-click graph)"
          onclick={() => openInspector(i, p.spec)}
        >
          <Icons name="expand" size={13} />
        </button>
      </header>
      <SimPlot
        label={`${p.spec.title} graph`}
        input={{
          series: p.built.series,
          x: p.built.x,
          y: p.built.y,
          xRange: p.spec.x === "t" ? [doc.t0, doc.tEnd] : null,
          cursorT: doc.t,
          events: p.spec.x === "t" ? events : [],
          showLegend: p.built.series.length > 1,
          dataVersion: p.built.version,
          emptyText: doc.status === "error" ? "No data: fix the setup to run the simulation." : "Running the simulation…",
        }}
        sharedHover={hoverT}
        onHover={(t) => (hoverT = t)}
        onSeek={(t) => {
          doc.pause();
          doc.seek(t, true);
        }}
        onExpand={() => openInspector(i, p.spec)}
      />
    </section>
  {/each}
</div>

{#if inspectedSimPlot}
  <GraphInspectorModal
    simDoc={doc}
    simSpec={inspectedSimPlot.spec}
    graphKey={`sim:${doc.config.model.type}:${inspectedSimPlot.spec.id}`}
    compatKey={doc.config.model.type}
    onClose={() => graphInspector.close()}
  />
{/if}

<style>
  .graphs {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
  .graphs.single {
    grid-template-columns: 1fr;
  }
  .pane {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--bg-surface);
  }
  .pane + .pane {
    border-left: 1px solid var(--border);
  }
  header {
    height: 30px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 8px;
  }
  .picker {
    height: 22px;
    max-width: 220px;
    padding: 0 22px 0 6px;
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--text-primary);
    background-color: transparent;
    border-color: transparent;
    box-shadow: none;
  }
  @media (hover: hover) {
    .picker:hover {
      background-color: var(--bg-hover);
    }
  }
  .note {
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .expand-btn {
    margin-left: auto;
    width: 22px;
    min-width: 22px;
    height: 22px;
  }
  @container analysis (max-width: 640px) {
    .graphs {
      grid-template-columns: 1fr;
    }
    .pane + .pane {
      display: none;
    }
  }
</style>
