// ship notices and a link to the matching source alongside each static site build
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", maxBuffer: 32 << 20 });
const read = (path) => readFileSync(path, "utf8").trim();
const texts = new Map();
function collect(folder, label) {
  const matches = readdirSync(folder, { withFileTypes: true }).filter(
    (file) => file.isFile() && /^(licen[cs]e|notice|copying|copyright)/i.test(file.name)
  );
  if (!matches.length) throw Error("Missing licenses for " + label);
  for (const file of matches) {
    const text = read(join(folder, file.name));
    if (!texts.has(text)) texts.set(text, new Set());
    texts.get(text).add(label);
  }
}

const target = "wasm32-unknown-unknown";
const tree = run("cargo", ["tree", "--locked", "-p", "tracker-browser", "--target", target,
  "--edges", "normal", "--prefix", "none", "--format", "{p}"]);
const names = new Set(tree.split("\n").map((row) => row.split(" ").slice(0, 2).join(" ")));
const metadata = JSON.parse(run("cargo", ["metadata", "--format-version", "1", "--locked", "--filter-platform", target]));
for (const pkg of metadata.packages) {
  if (!pkg.source || !names.has(pkg.name + " v" + pkg.version)) continue;
  collect(dirname(pkg.manifest_path), pkg.name + " " + pkg.version + "  https://crates.io/crates/" + pkg.name + "/" + pkg.version);
}
for (const name of ["svelte", "@tauri-apps/api", "mediabunny", "@hevcjs/core", "@hevcjs/mediabunny-plugin", "mp4box"]) {
  const directory = join(root, "frontend/node_modules", name);
  const { version } = JSON.parse(read(join(directory, "package.json")));
  collect(directory, name + " " + version + "  https://www.npmjs.com/package/" + name + "/v/" + version);
}
let ref = "main";
try {
  if (!run("git", ["status", "--porcelain"]).trim()) ref = run("git", ["rev-parse", "HEAD"]).trim();
} catch { /* Source archives have no Git history. */ }
const repo = "https://github.com/Orion-jada/tracker-port";
const notices = [
  repo + "/tree/" + ref,
  repo + "/archive/" + ref + ".zip",
  read(join(root, "NOTICE")),
  read(join(root, "LICENSE")),
  ...[...texts].map(([text, labels]) => [...labels].sort().join("\n") + "\n\n" + text),
];
writeFileSync(join(root, "frontend/dist-web/notices.txt"), notices.join("\n\n") + "\n");
writeFileSync(join(root, "frontend/dist-web/.nojekyll"), "");
