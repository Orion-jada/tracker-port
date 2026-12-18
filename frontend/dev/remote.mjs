// Development only: send one UI command to the running desktop app (see devRemote in vite.config.ts).
// Usage: npm run dev:remote -- <command> ['{"json":"args"}'] [--browser]
import { readFile } from "node:fs/promises";

const [cmd, raw, ...rest] = process.argv.slice(2);
if (!cmd) {
  console.error("usage: npm run dev:remote -- <state|mode|open-example|seek|click|select|type|key|zoom|compare-pref|theme> [json-args] [--browser]");
  process.exit(2);
}
const token = (await readFile(new URL("../node_modules/.cache/tp-dev-token", import.meta.url), "utf8")).trim();
const args = raw && raw !== "--browser" ? JSON.parse(raw) : null;
const target = [raw, ...rest].includes("--browser") ? "browser" : "desktop";
const res = await fetch("http://127.0.0.1:5173/__tp-dev", {
  method: "POST",
  headers: { "content-type": "application/json", "x-tp-dev-token": token },
  body: JSON.stringify({ cmd, args, target }),
});
console.log(res.status === 200 ? JSON.stringify(await res.json(), null, 2) : `${res.status} ${await res.text()}`);
