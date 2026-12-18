/**
 * Compare documents, one per open video experiment, plus the persisted display
 * preferences of the Compare workspace.
 */
import { workspace, type LabSession } from "../state/store.svelte";
import { CompareDoc } from "./compareDoc.svelte";
import type { CompareQuantityId } from "./quantities";

const docs = new Map<number, CompareDoc>();

export function compareDocFor(lab: LabSession): CompareDoc {
  // Forget comparisons for experiments that were closed
  const open = new Set(workspace.sessions.map((s) => s.session));
  for (const [id, d] of docs) {
    if (!open.has(id)) {
      d.dispose();
      docs.delete(id);
    }
  }
  let d = docs.get(lab.session);
  if (!d || d.lab !== lab) {
    d?.dispose();
    d = new CompareDoc(lab, (kind, text) => workspace.notify(kind, text));
    docs.set(lab.session, d);
  }
  return d;
}

export type GraphLayout = "overlay" | "split";

interface ComparePrefsData {
  showMeasured: boolean;
  showModelPath: boolean;
  showModelMarkers: boolean;
  showResiduals: boolean;
  graphLayout: GraphLayout;
  residualStrip: boolean;
  quantities: [CompareQuantityId, CompareQuantityId];
  inspectorOpen: boolean;
  graphsRatio: number;
}

const KEY = "compare-display-prefs";
const DEFAULTS: ComparePrefsData = {
  showMeasured: true,
  showModelPath: true,
  showModelMarkers: true,
  showResiduals: true,
  graphLayout: "overlay",
  residualStrip: true,
  quantities: ["y", "vy"],
  inspectorOpen: true,
  graphsRatio: 0.44,
};

function load(): ComparePrefsData {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<ComparePrefsData>) };
  } catch {
    return { ...DEFAULTS };
  }
}

class ComparePrefs {
  private initial = load();
  showMeasured = $state(this.initial.showMeasured);
  showModelPath = $state(this.initial.showModelPath);
  showModelMarkers = $state(this.initial.showModelMarkers);
  showResiduals = $state(this.initial.showResiduals);
  graphLayout = $state<GraphLayout>(this.initial.graphLayout);
  residualStrip = $state(this.initial.residualStrip);
  quantities = $state<[CompareQuantityId, CompareQuantityId]>(this.initial.quantities);
  inspectorOpen = $state(this.initial.inspectorOpen);
  graphsRatio = $state(this.initial.graphsRatio);

  snapshot(): ComparePrefsData {
    return {
      showMeasured: this.showMeasured,
      showModelPath: this.showModelPath,
      showModelMarkers: this.showModelMarkers,
      showResiduals: this.showResiduals,
      graphLayout: this.graphLayout,
      residualStrip: this.residualStrip,
      quantities: [...this.quantities] as [CompareQuantityId, CompareQuantityId],
      inspectorOpen: this.inspectorOpen,
      graphsRatio: this.graphsRatio,
    };
  }
}

export const comparePrefs = new ComparePrefs();

/** Transient Compare UI state shared by the top bar, shortcuts and the workspace. */
class CompareUi {
  /** Window too narrow to dock the inspector: it becomes a drawer over the analysis. */
  compact = $state(false);
  /** Drawer state in compact windows; not persisted, starts closed. */
  drawerOpen = $state(false);

  get inspectorVisible(): boolean {
    return this.compact ? this.drawerOpen : comparePrefs.inspectorOpen;
  }
  toggleInspector(): void {
    if (this.compact) this.drawerOpen = !this.drawerOpen;
    else comparePrefs.inspectorOpen = !comparePrefs.inspectorOpen;
  }
}

export const compareUi = new CompareUi();

$effect.root(() => {
  $effect(() => {
    const data = comparePrefs.snapshot();
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch {
      // Ignore quota or privacy errors
    }
  });
});
