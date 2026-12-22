"""Package the native Apple Silicon test build and its dependency notices."""
from collections import defaultdict
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "target" / "publish"
TAG = "v0.1.0-beta.2"
REPO = "https://github.com/Orion-jada/tracker-port"


def output(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True).strip()


def notices():
    metadata = json.loads(output(
        "cargo", "metadata", "--format-version", "1", "--locked",
        "--filter-platform", "aarch64-apple-darwin", "--features", "tracker-desktop/custom-protocol"))
    normal = output("cargo", "tree", "--locked", "-p", "tracker-desktop",
                    "--features", "custom-protocol", "--edges", "normal",
                    "--prefix", "none", "--format", "{p}")
    included = {tuple(line.split()[:2]) for line in normal.splitlines()}
    texts = defaultdict(list)
    licenses = Path(output("rustc", "--print", "sysroot")) / "share/doc/rust/licenses"
    mpl = next(Path(p["manifest_path"]).parent / "LICENSE" for p in metadata["packages"]
               if p["name"] == "cssparser")
    for p in metadata["packages"]:
        name, version = p["name"], p["version"]
        if not p["source"] or (name, "v" + version) not in included:
            continue
        label = f"{name} {version} ({p['license']}) https://crates.io/crates/{name}/{version}"
        path = Path(p["manifest_path"]).parent
        files = [f for f in path.iterdir() if f.is_file() and
                 f.name.upper().startswith(("LICENSE", "LICENCE", "COPYING", "NOTICE", "COPYRIGHT"))]
        if not files and name == "selectors":
            files = [mpl]
        if not files and (p["repository"] or "").endswith("/objc2"):
            mit = (licenses / "MIT.txt").read_text()
            texts[mit.replace("<year> <copyright holders>", "Mads Marquart and objc2 contributors")].append(label)
            continue
        if not files:
            raise ValueError(f"Check notices for {name}")
        for f in sorted(files):
            texts[f.read_text().strip()].append(label)
    for name in ("svelte", "@tauri-apps/api"):
        path = ROOT / "frontend/node_modules" / name
        version = json.loads((path / "package.json").read_text())["version"]
        for f in sorted(path.glob("LICENSE*")):
            texts[f.read_text().strip()].append(f"{name} {version}")
    return "\n\n".join("\n".join(sorted(names)) + "\n\n" + text for text, names in texts.items())


def main():
    dest = OUT / "mac"
    env = dict(os.environ, CARGO_TARGET_DIR=str(dest), MACOSX_DEPLOYMENT_TARGET="11.0",
               RUSTFLAGS=f"--remap-path-prefix={Path.home()}=/build",
               CARGO_PROFILE_RELEASE_STRIP="symbols")
    subprocess.run(["python3", "scripts/build-mac.py"], cwd=ROOT, check=True, env=env)
    app = dest / "release/Tracker Port.app"
    binary = app / "Contents/MacOS/tracker-desktop"
    if output("lipo", "-archs", binary) != "arm64" or b"/Users/" in binary.read_bytes():
        raise ValueError("Expected an arm64 build without local user paths")
    stem = f"Tracker-Port-{TAG[1:]}-macos-arm64"
    archive = OUT / (stem + ".zip")
    with tempfile.TemporaryDirectory(dir=OUT) as temp:
        stage = Path(temp) / stem
        stage.mkdir()
        shutil.copytree(app, stage / app.name)
        for file in ("LICENSE", "NOTICE", "START_HERE.txt"):
            shutil.copyfile(ROOT / file, stage / file)
        (stage / "DEPENDENCIES.txt").write_text(notices() + "\n")
        (stage / "SOURCE.txt").write_text(f"{REPO}/tree/{TAG}\n{REPO}/archive/refs/tags/{TAG}.zip\n")
        subprocess.run(["ditto", "-c", "-k", "--keepParent", "--norsrc", "--noextattr",
                        "--noqtn", stage, archive], check=True)
        extracted = Path(temp) / "unpacked"
        subprocess.run(["ditto", "-x", "-k", archive, extracted], check=True)
        subprocess.run(["codesign", "--verify", "--deep", "--strict",
                        extracted / stem / app.name], check=True)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    archive.with_suffix(".zip.sha256").write_text(f"{digest}  {archive.name}\n")
    print(archive, digest)


if __name__ == "__main__":
    main()
