import { graphInspector } from "../plots/inspectorState.svelte";

/** Which workspace fills the window: Video Analysis, Simulation or Compare. */
export type WorkspaceMode = "video" | "simulation" | "compare";

const KEY = "workspace-mode";

function initial(): WorkspaceMode {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "video" || v === "simulation" || v === "compare") return v;
  } catch {
    // Ignore
  }
  return "video";
}

class ModeStore {
  current = $state<WorkspaceMode>(typeof window === "undefined" ? "video" : initial());

  set(mode: WorkspaceMode): void {
    if (this.current !== mode) {
      graphInspector.close();
    }
    this.current = mode;
    try {
      localStorage.setItem(KEY, mode);
    } catch {
      // Ignore
    }
  }
}

export const mode = new ModeStore();
