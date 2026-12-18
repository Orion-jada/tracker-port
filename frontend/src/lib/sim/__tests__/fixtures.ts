/**
 * Test-only access to the shared backend fixtures in api/fixtures/simulation. These are
 * real outputs of the Rust engine; tests inject them through a test SimHost so the
 * frontend never needs (or computes) physics of its own.
 */
import type { SimHost } from "../host";
import type { SimArgs, SimReturns } from "../types";

const FIXTURES = import.meta.glob<unknown>("../../../../../api/fixtures/simulation/*.json", {
  eager: true,
  import: "default",
});

/** A fresh copy of a fixture (tests may hold references; nothing shares mutable state). */
export function fixture<T>(name: string): T {
  const data = FIXTURES[`../../../../../api/fixtures/simulation/${name}`];
  if (data === undefined) throw new Error(`No simulation fixture named ${name}`);
  return structuredClone(data) as T;
}

type Handler<K extends keyof SimArgs> = (args: SimArgs[K]) => SimReturns[K] | Promise<SimReturns[K]>;

/** A scripted host: each command answers from a handler; calls are recorded in order. */
export function testHost(handlers: { [K in keyof SimArgs]?: Handler<K> }): SimHost & {
  calls: { command: keyof SimArgs; args: unknown }[];
} {
  const calls: { command: keyof SimArgs; args: unknown }[] = [];
  return {
    kind: "test",
    calls,
    supports: (cmd) => cmd in handlers,
    invoke: (async (command: keyof SimArgs, args: unknown) => {
      calls.push({ command, args });
      const h = handlers[command] as ((a: unknown) => unknown) | undefined;
      if (!h) throw `unsupported: ${command}`;
      return h(args);
    }) as SimHost["invoke"],
  };
}

/** Let queued promise callbacks run. */
export async function flush(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 0));
}
