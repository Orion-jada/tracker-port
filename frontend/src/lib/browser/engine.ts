let worker: Worker | undefined;
let sequence = 0;
const pending = new Map<number, { resolve: (result: unknown) => void; reject: (reason: string) => void }>();

function start(): Worker {
  const w = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
  w.onmessage = ({ data }) => {
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    if (data.error !== undefined) request.reject(data.error);
    else request.resolve(data.result);
  };
  w.onerror = () => {
    for (const request of pending.values()) request.reject("Browser engine failed. Reload the page.");
    pending.clear();
    w.terminate();
    worker = undefined;
  };
  return w;
}

export function call<T = unknown>(command: string, args: unknown, file?: File, pixels?: ArrayBuffer): Promise<T> {
  worker ??= start();
  const id = ++sequence;
  const url = new URL(import.meta.env.DEV ? "/__sim-preview.wasm" : "engine.wasm?v=3", document.baseURI).href;
  // Svelte state can contain proxies. Serialize before crossing the worker boundary.
  const json = JSON.stringify(args ?? {});
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve: (v) => resolve(v as T), reject });
    try {
      worker!.postMessage({ id, command, json, file, url, pixels }, pixels ? [pixels] : []);
    } catch (e) {
      pending.delete(id);
      reject(e);
    }
  });
}

export function download(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
