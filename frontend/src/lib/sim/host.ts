/**
 * Simulation host adapter.
 *
 * Native Tauri IPC and the browser worker run the same Rust simulation crate.
 */
import { invoke } from "@tauri-apps/api/core";
import type { SimArgs, SimInvoke, SimReturns } from "./types";

export type SimHostKind = "desktop" | "preview" | "unavailable" | "test";

export interface SimHost {
  readonly kind: SimHostKind;
  invoke: SimInvoke;
  /** Commands this host can serve (native dialogs need the desktop app). */
  supports(command: keyof SimArgs): boolean;
}

const PREVIEW_COMMANDS = new Set<keyof SimArgs>([
  "sim_catalog",
  "sim_validate_expression",
  "sim_run",
  "sim_cancel",
  "sim_field_grid",
  "sim_csv",
]);

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function createDesktopHost(): SimHost {
  return {
    kind: "desktop",
    invoke: ((command, args) => invoke(command, args)) as SimInvoke,
    supports: () => true,
  };
}

function createPreviewHost(): SimHost {
  const commands = new Set(PREVIEW_COMMANDS);
  if (import.meta.env.MODE === "chromebook") {
    commands.add("sim_derive_initial_conditions");
    commands.add("sim_compare_experiment");
    commands.add("sim_export_comparison_csv");
  }
  return {
    kind: "preview",
    supports: (command) => commands.has(command),
    invoke: (async (command: keyof SimArgs, args: SimArgs[keyof SimArgs]) => {
      if (command === "sim_cancel") return true;
      if (!commands.has(command)) {
        throw "desktop_only: this action needs the Tracker Port desktop app.";
      }
      // Yield so a burst of slider edits can coalesce before submitting work.
      await new Promise((r) => setTimeout(r, 0));
      if (!import.meta.env.DEV && import.meta.env.MODE !== "chromebook") throw "desktop_only";
      const { call, download } = await import("../browser/engine");
      if (command === "sim_export_comparison_csv") {
        download("Comparison.csv", await call<string>(command, args), "text/csv");
        return true;
      }
      return call(command, args);
    }) as SimInvoke,
  };
}

function createUnavailableHost(): SimHost {
  return {
    kind: "unavailable",
    supports: () => false,
    invoke: (() =>
      Promise.reject(
        "Simulation engine unavailable. Launch the desktop app with `cargo run --locked -p tracker-desktop`."
      )) as SimInvoke,
  };
}

let cached: SimHost | null = null;

export function getSimHost(): SimHost {
  if (!cached) {
    if (isTauriRuntime()) cached = createDesktopHost();
    else if (import.meta.env.DEV || import.meta.env.MODE === "chromebook") cached = createPreviewHost();
    else cached = createUnavailableHost();
  }
  return cached;
}

export function setSimHostForTests(host: SimHost | null): void {
  cached = host;
}

/** Errors that mean "a newer request replaced this one" and must be ignored silently. */
export function isSupersededError(err: unknown): boolean {
  const raw = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
  return raw === "cancelled" || raw === "superseded";
}

/** Student-facing wording for `sim_*` rejections. */
export function simErrorMessage(err: unknown): string {
  const raw = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
  const [code, ...rest] = raw.split(": ");
  const detail = rest.join(": ");
  const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
  switch (code) {
    case "invalid_config":
      return cap(detail.replace(/_/g, " ")) || "These settings are outside the model's valid range.";
    case "invalid_expression":
      return `Expression: ${detail}`;
    case "numerical_instability":
      return `The solver became unstable. ${cap(detail)}`;
    case "insufficient_data":
      return cap(detail) || "Not enough marked frames in the selected range.";
    case "stale_revision":
      return "The experiment changed. Refreshing the comparison.";
    case "session_closed":
      return "This experiment is closed.";
    case "desktop_only":
      return cap(detail);
    default:
      return cap(raw);
  }
}

/**
 * Latest-wins request channel. Each channel name carries a per-page nonce so a reloaded
 * frontend never collides with request IDs the long-lived host already saw.
 */
const PAGE_NONCE = Math.random().toString(36).slice(2, 8);

export class SimChannel {
  readonly name: string;
  private counter = 0;

  constructor(base: string) {
    this.name = `${base}:${PAGE_NONCE}`;
  }

  next(): number {
    this.counter += 1;
    return this.counter;
  }

  isLatest(id: number): boolean {
    return id === this.counter;
  }
}

/**
 * Coalesces rapid requests (slider drags, handle drags) so at most one call is in flight
 * per channel; the most recent pending input runs as soon as the previous one settles.
 */
export class Coalescer<I, O> {
  private inFlight = false;
  private pending: { input: I } | null = null;

  constructor(
    private readonly run: (input: I) => Promise<O>,
    private readonly onResult: (output: O, input: I) => void,
    private readonly onError: (err: unknown, input: I) => void
  ) {}

  push(input: I): void {
    this.pending = { input };
    if (!this.inFlight) void this.drain();
  }

  get busy(): boolean {
    return this.inFlight || this.pending !== null;
  }

  private async drain(): Promise<void> {
    while (this.pending) {
      const { input } = this.pending;
      this.pending = null;
      this.inFlight = true;
      try {
        const out = await this.run(input);
        // A newer input arrived while computing: skip this stale result.
        if (!this.pending) this.onResult(out, input);
      } catch (err) {
        if (!this.pending && !isSupersededError(err)) this.onError(err, input);
      } finally {
        this.inFlight = false;
      }
    }
  }
}

export type { SimArgs, SimReturns };
