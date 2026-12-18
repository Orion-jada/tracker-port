/** Display preferences for the simulation stage (persisted per user, not per file). */
const KEY = "sim-display-prefs";

export type TrailMode = "off" | "past" | "full";
export type GridMode = "off" | "major" | "fine";
export type SimTool = "move" | "pan" | "measure";

interface Persisted {
  trail: TrailMode;
  ghosts: boolean;
  grid: GridMode;
  axes: boolean;
  snap: boolean;
  showVelocity: boolean;
  showAcceleration: boolean;
  showForce: boolean;
  showFbd: boolean;
  showEnergyBars: boolean;
  libraryOpen: boolean;
  inspectorOpen: boolean;
  analysisRatio: number;
  graphCount: 1 | 2;
  loop: boolean;
}

const DEFAULTS: Persisted = {
  trail: "full",
  ghosts: true,
  grid: "fine",
  axes: true,
  snap: false,
  showVelocity: true,
  showAcceleration: false,
  showForce: false,
  showFbd: false,
  showEnergyBars: false,
  libraryOpen: true,
  inspectorOpen: true,
  analysisRatio: 0.36,
  graphCount: 2,
  loop: false,
};

function read(): Persisted {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Persisted>) };
  } catch {
    // Storage unavailable
  }
  return { ...DEFAULTS };
}

class SimPrefs {
  private initial = typeof window === "undefined" ? DEFAULTS : read();
  trail = $state<TrailMode>(this.initial.trail);
  ghosts = $state(this.initial.ghosts);
  grid = $state<GridMode>(this.initial.grid);
  axes = $state(this.initial.axes);
  snap = $state(this.initial.snap);
  showVelocity = $state(this.initial.showVelocity);
  showAcceleration = $state(this.initial.showAcceleration);
  showForce = $state(this.initial.showForce);
  showFbd = $state(this.initial.showFbd);
  showEnergyBars = $state(this.initial.showEnergyBars);
  libraryOpen = $state(this.initial.libraryOpen);
  inspectorOpen = $state(this.initial.inspectorOpen);
  analysisRatio = $state(this.initial.analysisRatio);
  graphCount = $state<1 | 2>(this.initial.graphCount);
  loop = $state(this.initial.loop);
  tool = $state<SimTool>("move");

  save(): void {
    const data: Persisted = {
      trail: this.trail,
      ghosts: this.ghosts,
      grid: this.grid,
      axes: this.axes,
      snap: this.snap,
      showVelocity: this.showVelocity,
      showAcceleration: this.showAcceleration,
      showForce: this.showForce,
      showFbd: this.showFbd,
      showEnergyBars: this.showEnergyBars,
      libraryOpen: this.libraryOpen,
      inspectorOpen: this.inspectorOpen,
      analysisRatio: this.analysisRatio,
      graphCount: this.graphCount,
      loop: this.loop,
    };
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch {
      // Ignore
    }
  }
}

export const simPrefs = new SimPrefs();

if (typeof window !== "undefined") {
  $effect.root(() => {
    $effect(() => {
      // Touch every persisted field, then save
      void [simPrefs.trail, simPrefs.ghosts, simPrefs.grid, simPrefs.axes, simPrefs.snap, simPrefs.showVelocity, simPrefs.showAcceleration, simPrefs.showForce, simPrefs.showFbd, simPrefs.showEnergyBars, simPrefs.libraryOpen, simPrefs.inspectorOpen, simPrefs.analysisRatio, simPrefs.graphCount, simPrefs.loop];
      simPrefs.save();
    });
  });
}
