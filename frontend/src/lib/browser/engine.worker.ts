import { unpackFrame, type Layout } from "./windows";
// One Rust instance per page. Keep numerical work and file hashing off the UI thread.
interface Bridge {
  memory: WebAssembly.Memory;
  bridge_buffer(len: number): number;
  bridge_alloc(len: number): number;
  bridge_free(ptr: number, len: number): void;
  bridge_call(cmd: number, cmdLen: number, args: number, argsLen: number): number;
  bridge_result_ptr(): number;
  bridge_result_len(): number;
  bridge_hash_chunk(ptr: number, len: number): void;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function call(b: Bridge, name: string, json: string): unknown {
  const command = enc.encode(name);
  const args = enc.encode(json);
  const cp = b.bridge_alloc(command.length);
  const ap = b.bridge_alloc(args.length);
  try {
    new Uint8Array(b.memory.buffer, cp, command.length).set(command);
    new Uint8Array(b.memory.buffer, ap, args.length).set(args);
    const code = b.bridge_call(cp, command.length, ap, args.length);
    const result = dec.decode(new Uint8Array(b.memory.buffer, b.bridge_result_ptr(), b.bridge_result_len()));
    if (code !== 0) throw result;
    return JSON.parse(result);
  } finally {
    b.bridge_free(cp, command.length);
    b.bridge_free(ap, args.length);
  }
}

async function fingerprint(b: Bridge, file: File) {
  const size = 1024 * 1024;
  call(b, "hash_start", "{}");
  const ptr = b.bridge_alloc(size);
  try {
    for (let i = 0; i < file.size; i += size) {
      const bytes = new Uint8Array(await file.slice(i, i + size).arrayBuffer());
      new Uint8Array(b.memory.buffer, ptr, bytes.length).set(bytes);
      b.bridge_hash_chunk(ptr, bytes.length);
    }
    return call(b, "hash_end", "{}");
  } finally {
    b.bridge_free(ptr, size);
  }
}

let engine: Bridge | undefined;
async function load(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw "Unable to load the Rust engine. Check the site files and reload.";
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
  return instance.exports as unknown as Bridge;
}

interface Request { id: number; url: string; command: string; json: string; file?: File; pixels?: ArrayBuffer }
let queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<Request>) => {
  queue = queue.then(async () => {
    const { id, url, command, json, file, pixels } = data;
    try {
      engine ??= await load(url);
      if (command === "scan_begin" || command === "scan_frame" || command === "open_tracker" || command === "lab_straighten") {
        if (!pixels) throw "Missing input bytes";
        const layout: Layout | undefined = command === "scan_frame" ? JSON.parse(json).layout : undefined;
        const size = layout ? layout.width * layout.height * 4 : pixels.byteLength;
        const ptr = engine.bridge_buffer(size);
        if (!ptr) throw "Empty or oversized input";
        const target = new Uint8Array(engine.memory.buffer, ptr, size);
        if (layout) unpackFrame(target, new Uint8Array(pixels), layout);
        else target.set(new Uint8Array(pixels));
      }
      const result = file ? await fingerprint(engine, file) : call(engine, command, json);
      self.postMessage({ id, result });
    } catch (e) {
      self.postMessage({ id, error: String(e) });
    }
  });
};
export {};
