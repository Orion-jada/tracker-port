/** Undo/redo of simulation configurations. One entry per completed gesture or edit. */
import type { SimulationConfig } from "./types";

export interface HistoryEntry {
  config: SimulationConfig;
  label: string;
}

export class ConfigHistory {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  constructor(private readonly limit = 200) {}

  push(previous: SimulationConfig, label: string): void {
    this.undoStack.push({ config: previous, label });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(current: SimulationConfig): HistoryEntry | null {
    const e = this.undoStack.pop();
    if (!e) return null;
    this.redoStack.push({ config: current, label: e.label });
    return e;
  }

  redo(current: SimulationConfig): HistoryEntry | null {
    const e = this.redoStack.pop();
    if (!e) return null;
    this.undoStack.push({ config: current, label: e.label });
    return e;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }
  get undoLabel(): string | null {
    return this.undoStack.at(-1)?.label ?? null;
  }
  get redoLabel(): string | null {
    return this.redoStack.at(-1)?.label ?? null;
  }
}
