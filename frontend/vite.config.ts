import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

/**
 * Serve the Rust engine compiled to WebAssembly so the
 * Simulation workspace can be previewed in a plain browser. Build it with
 * `npm run sim:preview-wasm`. Only the Chromebook build includes it in production.
 */
function simPreviewEngine(): Plugin {
  const wasmPath = fileURLToPath(
    new URL(
      "../target/wasm32-unknown-unknown/release/tracker_browser.wasm",
      import.meta.url
    )
  );
  return {
    name: "sim-preview-engine",
    apply: (_config, env) => env.command === "serve" || env.mode === "chromebook",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        if (ctx.server) return;
        const content = [
          "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'",
          "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data:",
          "object-src 'none'", "base-uri 'none'", "form-action 'none'",
        ].join("; ");
        return [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content }, injectTo: "head-prepend" }];
      },
    },
    async generateBundle() {
      const tutorial = new URL("../assets/ball-toss-tutorial.mp4", import.meta.url);
      this.emitFile({ type: "asset", fileName: "ball-toss-tutorial.mp4", source: await readFile(tutorial) });
      // Use same-origin worker assets so the app needs no blob worker permission.
      for (const asset of ["mediabunny-plugin/dist/decode-worker.js", "core/dist/wasm/hevc-decode.js", "core/dist/wasm/hevc-decode.wasm"]) {
        const source = await readFile(new URL("./node_modules/@hevcjs/" + asset, import.meta.url));
        this.emitFile({ type: "asset", fileName: "assets/" + asset.split("/").pop(), source });
      }
      for (const fileName of ["benchmark-120.mp4", "benchmark-4k.mp4", "benchmark-hevc.mp4"]) {
        const source = await readFile(new URL("../assets/" + fileName, import.meta.url));
        this.emitFile({ type: "asset", fileName, source });
      }
      this.emitFile({ type: "asset", fileName: "engine.wasm", source: await readFile(wasmPath) });
    },
    configureServer(server) {
      server.middlewares.use("/__sim-preview.wasm", async (_req, res) => {
        try {
          const bytes = await readFile(wasmPath);
          res.setHeader("Content-Type", "application/wasm");
          res.setHeader("Cache-Control", "no-store");
          res.end(bytes);
        } catch {
          res.statusCode = 404;
          res.end("Run `npm run sim:preview-wasm` to build the preview engine.");
        }
      });
    },
  };
}

/**
 * Development only: drive the running desktop app from a terminal for UI testing
 * (`npm run dev:remote -- <command> [json-args]`). Commands go over Vite's HMR socket to
 * src/lib/dev/remote.ts, which only runs a fixed list of UI actions. Requests need the
 * per-run token written to node_modules/.cache/tp-dev-token. Never part of a build.
 */
function devRemote(): Plugin {
  const token = randomBytes(16).toString("hex");
  const tokenPath = fileURLToPath(new URL("./node_modules/.cache/tp-dev-token", import.meta.url));
  return {
    name: "tracker-dev-remote",
    // Not under Vitest, which also starts a Vite server and would replace the token
    apply: (_config, env) => env.command === "serve" && !process.env.VITEST,
    async configureServer(server) {
      await mkdir(fileURLToPath(new URL("./node_modules/.cache/", import.meta.url)), { recursive: true });
      await writeFile(tokenPath, token, { mode: 0o600 });
      const waiting = new Map<string, (data: unknown) => void>();
      server.ws.on("tp:dev-reply", (data: { id: string; result: unknown }) => {
        waiting.get(data.id)?.(data.result);
        waiting.delete(data.id);
      });
      server.middlewares.use("/__tp-dev", (req, res) => {
        if (req.method !== "POST" || req.headers["x-tp-dev-token"] !== token) {
          res.statusCode = 403;
          res.end();
          return;
        }
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const id = randomBytes(6).toString("hex");
          let msg: { cmd?: string; args?: unknown; target?: string };
          try {
            msg = JSON.parse(body || "{}");
          } catch {
            res.statusCode = 400;
            res.end("bad json");
            return;
          }
          const timer = setTimeout(() => {
            waiting.delete(id);
            res.statusCode = 504;
            res.end(JSON.stringify({ error: "no reply from the app" }));
          }, 8000);
          waiting.set(id, (result) => {
            clearTimeout(timer);
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(result ?? null));
          });
          server.ws.send({ type: "custom", event: "tp:dev", data: { id, cmd: msg.cmd, args: msg.args ?? null, target: msg.target ?? "desktop" } });
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [svelte(), simPreviewEngine(), devRemote()],
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    fs: {
      allow: [".."],
    },
  },
  build: {
    target: "esnext",
    outDir: "dist",
    emptyOutDir: true,
  },
});
