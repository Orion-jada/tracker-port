"""Build a self-contained, locally signed Mac app from the current checkout."""
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
EXE = "tracker-desktop"


def run(*args):
    subprocess.run(args, cwd=ROOT, check=True)


def main():
    if sys.platform != "darwin":
        raise SystemExit("The desktop build requires macOS.")
    config = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text())
    name, version = config["productName"], config["version"]
    target = ROOT / os.environ.get("CARGO_TARGET_DIR", "target") / "release"
    destination = target / f"{name}.app"
    if destination.is_symlink():
        raise SystemExit(f"Refusing to replace a symlink at {destination}")
    if destination.exists():
        existing = plistlib.loads((destination / "Contents/Info.plist").read_bytes())
        if not existing.get("TrackerPortLocalBuild") or existing.get("CFBundleIdentifier") != config["identifier"]:
            raise SystemExit(f"Another app already exists at {destination}")
        run("codesign", "--verify", "--strict", destination)

    run("npm", "--prefix", "frontend", "run", "build")
    run("cargo", "build", "--locked", "--release", "-p", EXE, "--bin", EXE,
        "--features", "custom-protocol")
    metadata = {
        "CFBundleName": name,
        "CFBundleDisplayName": name,
        "CFBundleIdentifier": config["identifier"],
        "CFBundleExecutable": EXE,
        "CFBundlePackageType": "APPL",
        "CFBundleShortVersionString": version,
        "CFBundleVersion": version,
        "CFBundleInfoDictionaryVersion": "6.0",
        "LSApplicationCategoryType": "public.app-category.education",
        "LSMinimumSystemVersion": "11.0",
        "NSHighResolutionCapable": True,
        "TrackerPortLocalBuild": True,
    }
    # Stage on the same volume. A failed build or signature check leaves the
    # previous local build in place. Never install into /Applications.
    with tempfile.TemporaryDirectory(dir=target, prefix="tracker-bundle-") as tmp:
        staged = Path(tmp) / destination.name
        contents = staged / "Contents"
        (contents / "MacOS").mkdir(parents=True)
        (contents / "Resources").mkdir()
        shutil.copy(target / EXE, contents / "MacOS" / EXE)
        (contents / "Info.plist").write_bytes(plistlib.dumps(metadata))
        run("plutil", "-lint", contents / "Info.plist")
        run("codesign", "--force", "--timestamp=none", "--sign", "-", staged)
        run("codesign", "--verify", "--strict", staged)
        previous = Path(tmp) / "previous.app"
        if destination.exists():
            destination.rename(previous)
        try:
            staged.rename(destination)
        except OSError:
            if previous.exists():
                previous.rename(destination)
            raise
    print(f"Local Mac build ready at {destination}")


if __name__ == "__main__":
    main()
