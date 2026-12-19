import type { Opened, RecoveryEntry, Snapshot } from "../adapter/types";
import { call } from "./engine";

// Keep project data for reloads in the same tab. Never store the source movie.
const PREFIX = "tracker-port:recovery:";
function read(id: string): { entry: RecoveryEntry; text: string } {
  const raw = sessionStorage.getItem(PREFIX + id);
  if (!raw) throw "This recovery copy is no longer available.";
  return JSON.parse(raw);
}

export class TabRecovery {
  private active = new Map<number, string>();

  list() {
    const entries: RecoveryEntry[] = [];
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(PREFIX)) continue;
      const id = key.slice(PREFIX.length);
      if ([...this.active.values()].includes(id)) continue;
      try {
        const { entry } = read(id);
        if (entry.id === id) entries.push(entry);
      } catch { /* A damaged copy should not hide other experiments. */ }
    }
    return entries.sort((a, b) => b.updated_ms - a.updated_ms);
  }

  async restore(id: string, session: number) {
    if ([...this.active.values()].includes(id)) throw "This experiment is already open.";
    const { text, entry } = read(id);
    const name = (entry.source_name ?? "Recovered experiment").replace(/\.[^.]+$/, "") + ".json";
    const opened = await call<Opened>("recover_project", { session, name, text });
    this.active.set(session, id);
    return opened;
  }

  discard(id: string) {
    if ([...this.active.values()].includes(id)) throw "This experiment is open.";
    sessionStorage.removeItem(PREFIX + id);
  }

  clear(session: number) {
    const id = this.active.get(session);
    if (id) sessionStorage.removeItem(PREFIX + id);
    this.active.delete(session);
  }

  async checkpoint(state: Snapshot) {
    const { session, history, tracks } = state;
    try {
      if (!history.dirty) {
        this.clear(session);
      } else {
        const id = this.active.get(session) ?? crypto.randomUUID();
        const entry: RecoveryEntry = {
          id, updated_ms: Date.now(), source_name: state.filename ?? state.source?.name ?? null,
          tracks: tracks.length, marks: tracks.reduce((n, track) => n + track.marks.length, 0),
        };
        const text = await call<string>("project_json", { session, revision: history.revision });
        sessionStorage.setItem(PREFIX + id, JSON.stringify({ entry, text }));
        this.active.set(session, id);
      }
    } catch {
      state.recovery_error = "tab storage unavailable or full";
    }
    return state;
  }
}
