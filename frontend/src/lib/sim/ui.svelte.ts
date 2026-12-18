/** Transient Simulation workspace UI state shared by the top bar and the workspace. */
import type { MiniLab } from "./labs";
import { simPrefs } from "./simPrefs.svelte";

class SimUi {
  lab = $state.raw<MiniLab | null>(null);
  /** Window too narrow to dock the library: it becomes a drawer over the canvas. */
  narrow = $state(false);
  /** Drawer state on narrow windows; not persisted, starts closed. */
  drawerOpen = $state(false);

  get libraryVisible(): boolean {
    return this.narrow ? this.drawerOpen : simPrefs.libraryOpen;
  }
  set libraryVisible(v: boolean) {
    if (this.narrow) this.drawerOpen = v;
    else simPrefs.libraryOpen = v;
  }
  /** The top-bar button and ⌥⌘L: leave a running lab, or show/hide the library. */
  toggleLibrary(): void {
    if (this.lab) this.lab = null;
    else this.libraryVisible = !this.libraryVisible;
  }
}

export const simUi = new SimUi();
