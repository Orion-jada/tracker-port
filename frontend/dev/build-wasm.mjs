import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const flags = [
  "--remap-path-prefix=" + homedir() + "=/build",
  "--remap-path-prefix=" + root + "=/source/",
];
execFileSync("cargo", ["build", "--locked", "--release", "-p", "tracker-browser",
  "--target", "wasm32-unknown-unknown", "--target-dir", "target"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") },
});
