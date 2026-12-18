"""Decode local synthetic fixtures, cross-check timestamps and verify upright pixels."""
from fractions import Fraction
import argparse
import csv
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "target/release/tracker-cli"


def run(*args):
    return subprocess.check_output(args)


def make(*args):
    run("ffmpeg", "-nostdin", "-loglevel", "error", *args)


def check_timing(path, count):
    project = json.loads(run(CLI, "new", path))
    frames = json.loads(run("ffprobe", "-v", "error", "-select_streams", "v:0",
                            "-show_entries", "frame=pts:stream=time_base", "-of", "json", path))
    unit = Fraction(frames["streams"][0]["time_base"])
    expected = [int(frame["pts"]) * unit for frame in frames["frames"]]
    actual = [Fraction(t["ticks"], t["scale"]) for t in project["media"]["timestamps"]]
    if len(actual) != count or actual != expected:
        raise ValueError(f"Frame timing mismatch in {path.name}")
    return project["media"]

def check_lab(tmp):
    # Synthetic 30 fps motion. Downward acceleration is 0.2 px/frame².
    # At 20 px/m this corresponds to a vertical acceleration of -9 m/s².
    clip = tmp / "fall.mp4"
    frames = bytearray()
    for n in range(24):
        pixels = bytearray(200*120)
        cx, cy = 20+5*n, 20+round(0.1*n*n)
        for dx in range(-4, 5):
            for dy in range(-4, 5):
                if dx*dx+dy*dy <= 16:
                    pixels[(cy+dy)*200+cx+dx] = 255
        frames.extend(pixels)
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "gray",
                    "-video_size", "200x120", "-framerate", "30", "-i", "pipe:0", "-pix_fmt",
                    "yuv420p", "-c:v", "libx264", "-crf", "15", clip], input=frames, check=True)
    blank, edits, seed, opts, final = (tmp / f"{name}.json" for name in
                                       ["blank", "edits", "seed", "opts", "final"])
    run(CLI, "start", clip, blank)
    edits.write_text(json.dumps([
        dict(type="calibrate", a=dict(x=0,y=0), b=dict(x=20,y=0), length_m=1,
             origin_px=dict(x=20,y=20), angle_rad=0),
        dict(type="set_track", id=1, name="Ball", mass_kg=0.2),
        dict(type="place", track=1, frame=0, pixel=dict(x=20,y=20))
    ]))
    run(CLI, "edit", blank, edits, seed)
    opts.write_text(json.dumps(dict(track=1, start=0, end=23, radius=7, search=12, minimum=0.8)))
    result = json.loads(run(CLI, "track", seed, clip, opts, final))
    if result["accepted"] != 23 or result["stop"]["reason"] != "complete":
        raise ValueError(f"Marker lost in a synthetic clip {result}")
    analysis = json.loads(run(CLI, "analyze", final))
    ay = analysis["fitted_ay_m_s2"]
    if abs(ay+9) > 0.15 or abs(analysis["x_fit"]["c1_m_s"]-7.5) > 0.02:
        raise ValueError(f"Synthetic trajectory mismatch {analysis['y_fit']}")
    rows = list(csv.DictReader(io.StringIO(run(CLI, "csv", final, "1").decode())))
    if len(rows) != 24 or rows[0]["kinetic_j"] or abs(float(rows[8]["px_kg_m_s"])-1.5) > 0.02:
        raise ValueError("Mass, velocity or gap lost in CSV export")
    print(f"Synthetic experiment tracked all 24 points, fitted ay = {ay:.4f} m/s², CSV verified.")
    options = json.dumps(dict(window=11, position_sigma_px=0.5))
    measurements = list(csv.DictReader(io.StringIO(
        run(CLI, "measurements", final, options, "1", "--csv").decode())))
    center = [row for row in measurements if row["window_used"] == "11"]
    if len(center) != 14 or any(float(row["sigma_ay_m_s2"]) <= 0 for row in center):
        raise ValueError("Missing derivative fit or uncertainty for synthetic marks")
    def rms_error(field):
        return (sum((float(row[field]) + 9) ** 2 for row in center) / len(center)) ** 0.5
    raw, estimated = rms_error("raw_ay_m_s2"), rms_error("ay_m_s2")
    if estimated >= raw * 0.5:
        raise ValueError("Smoothed acceleration no longer improves the known trajectory")
    print(f"Acceleration RMS error over {len(center)} full windows fell from {raw:.3f} to {estimated:.3f} m/s².")


def check_lighting(tmp):
    # An exposure jump plus a three-pixel horizontal motion blur. Hide the
    # marker for one frame and make sure tracking cannot silently fill the gap.
    clip = tmp / "lighting.mp4"
    frames = bytearray()
    for n in range(20):
        pixels = bytearray([18 if n < 4 else 112]) * (200 * 120)
        if n != 14:
            for x in range(-5, 6):
                for y in range(-4, 5):
                    inside = sum((x + k)**2 + y*y <= 16 for k in [-1, 0, 1])
                    value = 216 * (x*x + y*y <= 16) if n < 4 else 42 * inside
                    pixels[(60+y)*200 + 22+7*n+x] += value
        frames.extend(pixels)
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "gray",
                    "-video_size", "200x120", "-framerate", "30", "-i", "pipe:0", "-pix_fmt",
                    "yuv420p", "-c:v", "libx264", "-crf", "15", clip], input=frames, check=True)
    project = tmp / "lighting.json"
    run(CLI, "start", clip, project)
    for start in (0, 15):
        edits, seed, opts, output = [tmp / f"light-{start}-{k}.json"
                                     for k in ("edit", "seed", "opts", "output")]
        edits.write_text(json.dumps([dict(type="place", track=1, frame=start,
                                          pixel=dict(x=22+7*start, y=60))]))
        run(CLI, "edit", project, edits, seed)
        opts.write_text(json.dumps(dict(track=1, start=start, end=19, radius=7, search=12, minimum=0.8,
                                        max_gap=0)))
        result = json.loads(run(CLI, "track", seed, clip, opts, output))
        if start == 0:
            if result["accepted"] != 13 or result["stop"].get("frame") != 14 or result["stop"]["reason"] != "lost":
                raise ValueError(f"Expected a stop at the occlusion, got {result}")
        elif result["accepted"] != 4 or result["stop"]["reason"] != "complete":
            raise ValueError(f"Could not resume after occlusion: {result}")
        project = output
    marks = json.loads(project.read_text())["experiment"]["tracks"][0]["marks"]
    if [m["frame"] for m in marks] != [i for i in range(20) if i != 14]:
        raise ValueError("Incorrect gap in recovered track")
    worst = max(abs(m["pixel"]["x"]-22-7*m["frame"]) + abs(m["pixel"]["y"]-60) for m in marks)
    if worst > 0.3:
        raise ValueError(f"Tracker moved off the marker by {worst:.3f} px")
    print(f"Exposure and blur passed. Stopped at frame 14, resumed at 15, maximum L1 error {worst:.3f} px.")


def camera_fixture(tmp):
    # Known camera translation, a stationary textured background and a target
    # moving at 3 pixels per step. The target disappears for four frames.
    import random
    randomizer = random.Random(42)
    bg = bytearray(randomizer.randrange(60, 210) for _ in range(424 * 280))
    frames = bytearray()
    for frame in range(36):
        dx = [0, 4, 8, 4, -6, -9, -2][frame % 7]
        dy = [0, -5, -7, 2, 6, 5][frame % 6]
        for y in range(240):
            start = (y + 20 - dy) * 424 + 20 - dx
            line = bg[start:start+384]
            if abs(y - 120 - dy) < 30:
                line[:] = bytes([30]) * 384
                if frame not in range(12, 16) and abs(y - 120 - dy) <= 4:
                    x = 90 + 3*frame + dx
                    line[x-4:x+5] = bytes([230]) * 9
            frames.extend(line)
    clip = tmp / "shake.mp4"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "gray",
                    "-video_size", "384x240", "-framerate", "30", "-i", "pipe:0", "-pix_fmt",
                    "yuv420p", "-c:v", "libx264", "-crf", "12", clip], input=frames, check=True)
    return clip


def check_uhd(tmp):
    # Open GOPs with B frames can make an independent seek land too late.
    # Full-frame hashes also catch a stale pixel cache after the retry.
    clip, portrait = tmp / "uhd.mov", tmp / "uhd-portrait.mov"
    make("-f", "lavfi", "-i", "testsrc2=size=3840x2160:rate=60", "-frames:v", "48",
         "-an", "-c:v", "libx265", "-preset", "ultrafast", "-tag:v", "hvc1",
         "-x265-params", "log-level=error:keyint=12:pools=4:open-gop=1", clip)
    make("-display_rotation", "90", "-i", clip, "-codec", "copy", portrait)
    check_timing(clip, 48)
    check_timing(portrait, 48)
    subprocess.run([CLI, "verify", clip, portrait], check=True)
    subprocess.run([CLI, "bench", portrait, "1", "proxy"], check=True)


def main(tmp, uhd):
    long, fast, portrait, uneven = [tmp / p for p in ("test60.mp4", "speedy.mov", "portrait.mov", "vfr.mp4")]
    make("-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=60:duration=5", "-an",
         "-c:v", "libx264", "-crf", "21", "-pix_fmt", "yuv420p", "-g", "120", "-preset", "veryfast", long)
    make("-f", "lavfi", "-i", "testsrc2=size=320x240:rate=240", "-frames:v", "50", "-pix_fmt", "yuv420p",
         "-c:v", "libx265", "-x265-params", "log-level=error", "-tag:v", "hvc1", fast)
    make("-display_rotation", "90", "-i", fast, "-codec", "copy", portrait)
    make("-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30:duration=2",
         "-vf", "select='not(eq(mod(n,5),2))'", "-fps_mode", "vfr", "-c:v", "libx264", uneven)
    check_timing(long, 300)
    check_timing(fast, 50)
    check_timing(uneven, 48)
    upright = check_timing(portrait, 50)
    if (upright["width"], upright["height"]) != (240, 320):
        raise ValueError("Incorrect portrait size")
    subprocess.run([CLI, "verify", long, fast, portrait, uneven], check=True)
    # FFmpeg display_rotation is counterclockwise. Compare every BGRA pixel.
    normal = memoryview(run(CLI, "frame", fast, "19")).cast("I")
    for angle in (90, 180, 270):
        path = portrait
        if angle != 90:
            path = tmp / f"rotated-{angle}.mov"
            make("-display_rotation", str(angle), "-i", fast, "-codec", "copy", path)
        rotated = memoryview(run(CLI, "frame", path, "19")).cast("I")
        for y in range(240):
            for x in range(320):
                dest = {90: 240*(319-x)+y, 180: 320*(239-y)+319-x, 270: 240*x+239-y}
                if normal[320*y+x] != rotated[dest[angle]]:
                    raise ValueError(f"Orientation mismatch at {x},{y} for {angle} degrees")
    print("All frame timestamps, seek hashes and rotated pixels match.")
    subprocess.run([CLI, "bench", long], check=True)
    check_lab(tmp)
    check_lighting(tmp)
    if uhd:
        check_uhd(tmp)
    subprocess.run(["cargo", "test", "--locked", "--offline", "-p", "tracker-desktop",
                    "--", "--ignored", "mac_video_and_marking", "mac_tutorial_end_to_end",
                    "mac_stabilize_and_reacquire"], cwd=ROOT, check=True,
                   env={**os.environ, "TRACKER_TEST_VIDEO": str(long),
                        "TRACKER_TEST_SHAKE": str(camera_fixture(tmp))})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--uhd", action="store_true", help="also verify 4K60 HEVC open-GOP seeking")
    with tempfile.TemporaryDirectory(prefix="tracker-tests-") as directory:
        main(Path(directory), parser.parse_args().uhd)
