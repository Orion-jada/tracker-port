/**
 * Session-scoped state for the enlarged Graph Inspector modal.
 *
 * Viewport zoom/pan and tool state remain strictly local to the inspector
 * (never modifying main inline graphs, calibration, or experimental marks),
 * are remembered per graph during the current session, and are automatically
 * cleared when sessions close or incompatible calibration/model changes occur.
 */
import type { AxisLock, ViewportBounds } from "./viewport";
import { cloneViewport } from "./viewport";

export type InspectorMode = "inspect" | "pan" | "box-zoom" | "measure" | "select-range";

export interface SavedInspectorGraphState {
  viewport: ViewportBounds | null;
  historyEntries: ViewportBounds[];
  historyIndex: number;
  mode: InspectorMode;
  snapToPoints: boolean;
  axisLock: AxisLock;
  showGrid: boolean;
  showMarkers: boolean;
  sidebarOpen: boolean;
  /** Compatibility signature (e.g. unit "m" vs "px" or model type) to clear stale bounds. */
  compatKey: string;
}

export type InspectorTarget =
  | { kind: "video"; sessionId: number; slot: "primary" | "secondary" }
  | { kind: "sim"; paneIndex: number; specId: string }
  | { kind: "compare"; sessionId: number; paneIndex: number };

class GraphInspectorStore {
  target = $state<InspectorTarget | null>(null);
  private cache = new Map<string, SavedInspectorGraphState>();

  get isOpen(): boolean {
    return this.target !== null;
  }

  open(target: InspectorTarget): void {
    this.target = target;
  }

  close(): void {
    this.target = null;
  }

  loadState(graphKey: string, compatKey: string): SavedInspectorGraphState | null {
    const saved = this.cache.get(graphKey);
    if (!saved) return null;
    if (saved.compatKey !== compatKey) {
      this.cache.delete(graphKey);
      return null;
    }
    return {
      ...saved,
      viewport: saved.viewport ? cloneViewport(saved.viewport) : null,
      historyEntries: saved.historyEntries.map(cloneViewport),
      axisLock: { ...saved.axisLock },
    };
  }

  saveState(graphKey: string, state: SavedInspectorGraphState): void {
    this.cache.set(graphKey, {
      ...state,
      viewport: state.viewport ? cloneViewport(state.viewport) : null,
      historyEntries: state.historyEntries.map(cloneViewport),
      axisLock: { ...state.axisLock },
    });
  }

  clearSession(sessionId: number): void {
    const videoPrefix = `video:${sessionId}:`;
    const comparePrefix = `compare:${sessionId}:`;
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith(videoPrefix) || key.startsWith(comparePrefix)) {
        this.cache.delete(key);
      }
    }
    if (
      this.target &&
      ((this.target.kind === "video" && this.target.sessionId === sessionId) ||
        (this.target.kind === "compare" && this.target.sessionId === sessionId))
    ) {
      this.target = null;
    }
  }

  clearSimulation(): void {
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith("sim:")) {
        this.cache.delete(key);
      }
    }
  }

  clearAll(): void {
    this.cache.clear();
    this.target = null;
  }
}

export const graphInspector = new GraphInspectorStore();
