# Tracker Port reference guide

[Back to the quick start](README.md)

## Build from source on macOS

Use current stable Rust, the Xcode command-line tools, Python 3 and a recent Node.js LTS with npm. Run these commands from the workspace root.

```sh
npm --prefix frontend ci
python3 scripts/build-mac.py
open "target/release/Tracker Port.app"
```

You can also double-click the app in Finder. It embeds the frontend and tutorial and runs without a development server. The script builds for the current Mac architecture, applies an ad hoc signature and verifies the bundle. Rebuild after source changes. The app stays in the build directory, separate from the original Tracker installation. Distribution signing, notarization and a final app icon remain pending.

To build and verify the Apple Silicon test archive from the release tag, run `python3 scripts/package-mac.py`. The archive and SHA-256 checksum are written to `target/publish`.

For live development, start `npm --prefix frontend run dev` in one terminal and `cargo run --locked -p tracker-desktop` in another. The Vite server binds to 127.0.0.1 on port 5173.

## License and credits

Tracker Port is an independent project inspired by Douglas Brown's [Tracker](https://github.com/OpenSourcePhysics/tracker) and Open Source Physics. Distributed under [GPL-3.0-or-later](LICENSE). See [NOTICE](NOTICE) for credits and sample data provenance. Please keep student videos and identifying details out of public issues.

## Simulation and Compare

The top bar switches between three workspaces: **Video Analysis** (⌘1), **Simulation** (⌘2) and **Compare** (⌘3).

- **Simulation** runs the Rust [`tracker-simulation`](crates/simulation) engine through the additive `sim_*` commands. Choose a model from the library or a guided mini-lab, drag initial positions and velocity vectors on the stage, or type exact values in the inspector. Play, step or scrub the result. Graphs, energy and momentum readouts, and live equations follow the playhead.
- **Compare** overlays a model on a tracked, calibrated video. **Fit to data** derives initial conditions from the marks. Rust evaluates the model at the video's corrected frame times, including iPhone slow motion, and reports residuals, RMS, bias, R² and optionally χ²ν. Editing a parameter re-runs the comparison immediately. ⌘E exports measured, predicted and residual columns to CSV.

## Chromebook preview

[Open Tracker Port in Chrome](https://orion-jada.github.io/tracker-port/). Choose **Ball Toss Tutorial** for a guided experiment, **Ball Toss Data** for a ready-made graph or **Open Video** for your own clip. For a first video, try a short H.264 MP4. Use Calibrate to set the scale, then Mark to click the object in successive frames. Expand a graph to zoom in. Simulation and Compare also work in the browser.

- Videos and project data are processed locally. The browser reads the selected file to verify its fingerprint. Site files load from GitHub Pages. There is no account or upload step.
- Save a JSON project before leaving. Keep the movie separately. Open the JSON to inspect data or choose **Relink** to select the matching video. Video work requires WebCodecs. When Chrome lacks native HEVC decoding, the app tries a local software decoder. Some profiles may fail or play slowly, especially at 4K. School policies may restrict downloads or file access. Check Downloads if the browser cannot confirm a save.
- MP4, MOV, M4V and WebM support depends on the device. The preview limits video to 100,000 frames and 4K dimensions and project input to 16 MiB. Start with a short 720p or 1080p clip on lower-powered devices.
- **Auto-track** follows up to 16 objects. Mark a distinctive spot on each object at the same starting frame, select the objects and click **Track**. Stop cancels the whole pass. Undo removes a completed batch. Check any gaps or low-confidence marks against the video.
- **Correct shake** estimates motion from the stationary background. Use it on the frame where you set the ruler. It adjusts the measurements and leaves the original video intact. Check that a stationary point stays still. Click **Shake correction: on** to remove it or choose what it follows.
- **Lens & angle**, inside Calibrate, corrects lens bend and a camera that was not square to the motion. See [Lens and camera angle](#lens-and-camera-angle).
- **iPhone timing** indicates an estimated speed change in a supported export. Click it to inspect the slow interval. Otherwise the app uses the movie timestamps. A manual frame rate applies to the whole clip, so use it only for uniformly slowed footage. If the export lacks timing metadata, check the original recording.
- **Slo-mo** is the default viewing speed for detected iPhone ramps and high-rate clips in Chrome. It follows the exported movie or plays native 120 or 240 fps footage at about 30 frames per second. It shows each selected frame, even if playback has to slow down. Choose **1×** to see the motion in real time. Both modes use the same experiment times for measurements and graphs.
- **Open Project** can also read compatible point-mass measurements from a single Tracker .trk or .trz tab. Use the Mac app for embedded movies. Save imports as JSON.
- If the page reloads unexpectedly, choose **Restore** in the same tab and relink the original video. These temporary copies depend on tab storage. Save a JSON project before closing the tab or returning a shared Chromebook.

### Test a school Chromebook

Open the [device benchmark](https://orion-jada.github.io/tracker-port/?benchmark) in Chrome, choose **Run benchmark** and keep that tab visible. The same link is on the welcome screen and under the sliders icon in the toolbar. The test runs locally on synthetic video. Choose **Download report** to save `tracker-benchmark.json` or **Copy report** to share the results yourself. Check school rules before sharing.

The test checks available decoders, runs 100 quadratic fits on a known trajectory, and tracks two balls for 54 frames each. It measures full-resolution seeks, decoding without a display speed limit, and frames drawn to a preview canvas. The 1080p clip contains 180 frames recorded at 120 fps, shown at 30 fps. Compare the standard and lightweight rows for missing frames and the longest gap. The 4K check plays 60 frames of upscaled synthetic slow motion and repeats tracking at full resolution. The last check tries a 24-frame 540p HEVC clip, even if the browser reports no native HEVC support. These short tests do not predict every recording.

For a real project, choose **Replay saved lab** and select its JSON and original movie together. It checks the file match, plays the saved clip, calculates measurements, creates CSV in memory, verifies a save and reopen, then tries tracking again from the first shared mark on up to two marked tracks. The replay uses fixed tracking settings. Check the timing and gaps as well as the mark count. A complete track can still follow the wrong object. The test changes only a temporary copy. Its separate report, `tracker-lab-replay.json`, contains counts, timings, dimensions and playback settings without filenames, video, coordinates or measurements.

**Auto** prefers standard quality when the HD preview draws every frame, averages at least 28 fps, has at most 5% of gaps over 50 ms and no gap of 150 ms or more. Otherwise it can choose lightweight after a better run. Only the recommended and manually chosen modes persist on this browser. Change **Preview quality** to override Auto. Lightweight caps playback at 720 pixels on the long edge and buffers fewer frames. Scrubbing uses up to 640 pixels. Pausing, tracking and measurement still use full resolution.

### Build and test the browser app

Use stable Rust and a current Node.js LTS. The production build serves the [Rust browser bridge](crates/browser/src) in a dedicated worker. The same Rust queries run on the Mac and in WebAssembly. The browser reads presentation timestamps from local video packets and checks the decoded sample before it permits marks.

```sh
rustup target add wasm32-unknown-unknown
npm --prefix frontend ci
npm --prefix frontend run build:web
npm --prefix frontend run test:web
npm --prefix frontend run preview:web
```

The end-to-end test uses a locally installed Google Chrome with a temporary profile, synthetic video and a sandboxed file handle in place of the system save dialog. The static site is in `frontend/dist-web/`. Serve it over HTTPS or localhost, including `engine.wasm`, `ball-toss-tutorial.mp4`, `notices.txt` and the assets folder. The published site uses the root of the separate `gh-pages` branch. Rebuild from a clean source commit to include its exact link in the notices.

For Simulations alone, build `npm --prefix frontend run sim:preview-wasm` once, then use `npm --prefix frontend run dev`. The layout harnesses at `/dev/harness/panel.html` and `/dev/harness/graph.html` draw recorded engine output. See [SIMULATION_UI.md](SIMULATION_UI.md) for the frontend architecture, [SIMULATION_API.md](SIMULATION_API.md) for the engine contract and [BACKEND_REQUESTS.md](BACKEND_REQUESTS.md) for open engine requests.

## Several objects and measurement noise in the app

- **Track several objects at once.** In the Track tool (T), open the objects chooser and select every object to follow, up to 16. Mark each one on the same full frame and press Track once. A single pass through the video follows all of them, and ⌘Z undoes the whole run. Radius, Search, Min match and End are shared, but any object can use custom values. The results panel on the video lists how many points each object gained and where it stopped: complete, at an existing mark, lost, or converged. Converged means two markers landed within one pixel of each other, usually because one object was marked twice. **Review** pauses on the stop frame with that object active, so one click re-marks it and Track continues from there.
- **Raw, smoothed and ±1σ.** The graph header switches velocity and acceleration between **Raw**, **Smoothed** and **Both**. Raw values are the original finite differences. Smoothed velocity uses every mark between gaps and works out from the marks how steady the motion is, how long each collision or push lasted, and which marks are stray clicks. It also gives a velocity on the first and last frames. Smoothed acceleration uses local quadratic fits. Hollow points mark frames where Rust kept the raw value, such as the acceleration at an impact. **±1σ** draws one-standard-deviation estimates as bars or a band. They are estimates under a noise model, not guaranteed bounds. **Measurement settings** sets the acceleration window, Auto or Manual position noise, optional scale and clock uncertainty, and segment breaks at known collisions. Positions always show the original marks. Fits, intervals, energy, momentum and Compare keep using the original measurements. The Data Table's **Smoothed** group lists the same values. **Export with Smoothing & Uncertainty…** writes them to CSV. Without a distance calibration the view and export use px, px/s and px/s².

## Automatic curve fits and graph images

- **Auto** in the Curve fit panel finds the most likely sequence of simple motions instead of forcing one curve through everything. It looks for rest, constant velocity, constant acceleration and oscillation, and fits every object shown on the graph. A sudden change in velocity, as in a collision, breaks the line with a dashed step and is listed with its size. A push that lasts several frames becomes its own short acceleration. Select a row in the list to go to its first frame, or choose a frame range to fit only part of the motion.
- The fit always uses the original positions, so x(t) and vₓ(t) describe the same motion. It adds a stretch only when the marks clearly support it. Small or gradual changes hidden by tracking noise stay in one stretch. The ± values cover scatter in the marks, not calibration or timing. Check the residuals before drawing conclusions about a short push.
- The graph's export menu saves an **SVG** or a **PNG** at 1920 × 1200, 2880 × 1800, 3840 × 2400 or 5760 × 3600 pixels. The choice also applies to **Copy image** and is remembered. An SVG stays sharp at any size.

## Try a lab without a video

Use current stable Rust and, on macOS, the Xcode command-line tools. Run from the workspace root.

```sh
cargo build --locked --release -p tracker-cli
target/release/tracker-cli analyze research/ball-toss-tracked.json
target/release/tracker-cli csv research/ball-toss-tracked.json 1
target/release/tracker-cli fit research/ball-toss-input.json '{"target":"Vy","model":"Linear","first":2,"last":12}'
target/release/tracker-cli autofit research/ball-toss-input.json '{"target":"Vy","first":2,"last":12}'
```

The [example experiment](research/ball-toss-tracked.json) is a 0.2 kg ball with one starting mark and ten positions estimated from video. The vertical fit gives about −10.274 m/s². The [original marks](research/ball-toss-input.json) give about −10.269 m/s². See the [reference measurements](research/BASELINE.md) for provenance, test conditions and reader timings.

The `fit` command fits vertical velocity from the original marks. Its slope is −10.272 m/s² over nine valid velocities. The `autofit` command finds the kind of motion by itself. For a spring or pendulum, choose `"model":"Sinusoidal"` with the relevant position or angle target and frame range. See [curve fitting](api/HANDOFF.md#curve-fitting) for units, sample requirements and limits.

## Interactive Ball Toss Tutorial & synthetic video

Click **Ball Toss Tutorial** on the welcome screen (or from the `+` menu) to open the guided 18-chapter walkthrough backed by the embedded synthetic lab video [assets/ball-toss-tutorial.mp4](assets/ball-toss-tutorial.mp4) (`960 × 540`, 30 fps, 60 frames). Regenerate the video deterministically with `python3 scripts/generate-ball-toss-video.py` (requires only Python 3 and FFmpeg).

The synthetic lab scene contains a 1.00 m calibration meter stick (`200 px/m`), a bouncing tossed Orange Ball (`g = 9.81 m/s²`, restitution `e = 0.65`), a synchronous 1D vertical Blue Ball for multi-object comparison and System Center-of-Mass analysis, and a Green Spring-Mass harmonic oscillator (`f = 1.25 Hz`, `T = 0.80 s`) for sinusoidal curve fitting.

Chapters 15–18 track both balls in one pass, review the markers lost at the frame 39 bounce and resume, compare raw and smoothed acceleration with ±1σ estimates, and show how a segment break keeps smoothing from blurring the bounce. Each live step uses the real engine. Where it helps, the guide prints the returned values under the step's button.

Saved tutorial experiments reopen as ordinary experiments with the built-in video attached. The Mac host checks the video fingerprint, dimensions and frame times. The JSON preserves lab data but does not store the guide's chapter position. Re-encoding or replacing the bundled MP4 can change its fingerprint, so keep the original bytes for compatibility.

For the orange ball from frames 36 through 41, the interval tool measures **net** vertical impulse, about +1.87 kg·m/s. Gravity contributes −0.41 kg·m/s over these five frame intervals, so the estimated impulse from the bench is +2.28 kg·m/s. The kinetic energy change is about −2.06 J.

## What runs

| Component | Implemented |
| --- | --- |
| [Rust engine](crates/engine/src/lib.rs) | Multiple point masses, clip selection and stride, scale and origin, subpixel marks, undo and redo, derivatives, linear and quadratic fits, rotational motion, center of mass, energy, momentum and interval measurements |
| [Mac reader](crates/video-macos/src/lib.rs) | AVFoundation through an [Objective-C bridge](crates/video-macos/src/reader.m), indexed presentation timestamps, exact frame requests, upright pixels and a bounded cache |
| [Lab documents](crates/lab/src/lib.rs) | Project saving, offline analysis, verified video relinking, CSV export and assisted tracking of distinctive features |
| [Desktop host](src-tauri/src/lib.rs) | Native file pickers, a worker per session, binary RGBA frame delivery, revision checks, rejection of marks from superseded or preview frames |
| [CLI](crates/cli/src/main.rs) | Create, edit, track, analyze and export projects. Verify decoded frames and benchmark seeks. |
| [Simulation engine](crates/simulation/src/lib.rs) | 18 physics models from projectiles to circuits, deterministic solvers, conservation diagnostics, initial-condition fitting and video comparison. See [status](SIMULATION_STATUS.md). |

## Work with a Mac video

```sh
target/release/tracker-cli start "/path/to/clip.mov" blank.json
target/release/tracker-cli edit blank.json edits.json marked.json
target/release/tracker-cli track marked.json "/path/to/clip.mov" options.json tracked.json
target/release/tracker-cli measurements tracked.json '{}' 1
target/release/tracker-cli measurements tracked.json '{"window":11,"position_sigma_px":0.5}' 1 --csv
target/release/tracker-cli analyze tracked.json 1
target/release/tracker-cli csv tracked.json 1
```

The three project-writing commands require unused output names. Use the actual positions and scale in your clip. The example below assumes a 1 m ruler spans 200 pixels, the first point is at (100, 150) and the video has at least 21 frames. Save an array of [edits](api/tracker.d.ts) in `edits.json`.

```json
[
  {"type":"calibrate","a":{"x":100,"y":300},"b":{"x":300,"y":300},"length_m":1,"origin_px":{"x":100,"y":300},"angle_rad":0},
  {"type":"set_track","id":1,"name":"Ball","mass_kg":0.2},
  {"type":"place","track":1,"frame":0,"pixel":{"x":100,"y":150}}
]
```

For manual tracking, add a placement per observed frame and analyze `marked.json` directly. To try assisted tracking, give `options.json` a starting mark, an inclusive end frame and search settings in pixels.

```json
{"track":1,"start":0,"end":20,"radius":7,"search":32,"minimum":0.65}
```

For a fast object, mark two consecutive clip steps by hand and start tracking on the second one. The tracker uses elapsed measurement time between marks to predict the next position. A single seed also works.

To track several objects in one video pass, the CLI accepts an array of 1–16 options objects in `options.json`. Give each a distinct track ID and a mark on the same start frame. The command reports the number of points added and the reason it stopped for each track. Losing one marker lets the others continue. If two proposed positions come within one pixel of each other, both searches stop for review. The [desktop API](api/HANDOFF.md#track-multiple-objects-in-one-pass) also supports this operation.

The tracker uses a fixed template. It works best with a high-contrast feature that stays about the same size. For small templates on high-resolution video, the tracker also samples a wider patch around the seed so it can see a sticker's outline and color. Search distance stays in full-resolution pixels. Review every run. A manual correction clears that point's score.

For a moving marker, an unsuccessful match triggers a retry with several amounts of motion blur along the predicted path. Seed the track on a sharp frame and leave some space around the marker. A sudden change in direction, an object crossing or a streak longer than the template may still require a manual correction.

After a temporary loss the tracker looks ahead through up to five missing steps. It needs two consecutive strong matches near the predicted path before accepting a return. Missing steps stay blank. Set `max_gap` in each options object to 0 for immediate stop, or 1–15 to change the limit. The tracker stops at existing marks and conflicts. Check identity after crossings or collisions, especially if two objects look alike. If recovery fails, resume from a new manual mark.

For a collision, give each track a mass and pass `1,2` as the final argument to `analyze` or `csv` to get system quantities. A single ID exports all measurement columns for that track. Omitting the ID from `csv` produces the original eight kinematics columns for the first track.

**Smoothed** measurements treat the motion before and after likely velocity jumps separately. During contact the velocity has a wide error bar, because a few marks cannot show how the push built up. The acceleration at contact keeps its raw value, which depends on the video frame rate. For impulse, compare momentum on the two sides of contact. See the [collision and motion blur benchmarks](research/COLLISION_AND_BLUR.md) for performance and limitations.

## Camera shake compensation

The Mac backend can estimate horizontal and vertical shifts, small rotations and slight changes in magnification. Use the calibration frame as the reference. **Correct shake** follows the whole picture. It ignores people as long as enough of the background holds still.

If people fill most of the scene or the scan fails, click **Shake correction: on** and drag a box around something fixed. The app opens this step by itself when a scan looks doubtful. Make the box as wide as the motion. Choose something as far from the camera as the motion, such as the track with the table edge below it. When a camera moves a lot, a table front that is closer than the track shifts by a different amount. In one test clip that put a stationary cart off by 13 pixels.

On the command line, `region` is the box in upright source pixels. Omit it to follow the whole picture.

```sh
target/release/tracker-cli stabilize tracked.json "/path/to/clip.mov" '{"reference":0,"region":{"x":300,"y":1290,"width":3450,"height":540}}' corrected.json
target/release/tracker-cli measurements corrected.json '{}' 1,2 --csv
```

The corrected project retains the original video link and all source marks. Measurements, fits, simulation comparisons and CSV use the reference frame. The video pixels stay unchanged. Future searches predict in the reference frame and look for the object in each actual image. A failed background match leaves a measurement gap. If fewer than 90% of the source frames match, the operation fails without committing a correction. Use a different reference region or leave compensation off.

This model assumes the tracked scene moves as one flat plane. It cannot correct perspective changes during the clip, large zooms, rolling shutter or different depths moving by different amounts. Check the result on a stationary feature. The [Mac API](api/HANDOFF.md#camera-compensation) supports cancellation, undo, redo and removing the correction. Save a separate copy for older builds that predate the camera field.

## Lens and camera angle

A phone lens bends straight lines slightly. A camera that isn't square to the track makes objects look larger at the near end. One ruler scale then reads too fast on one side and too slow on the other. The correction works out both from things you know about the scene.

1. Set the scale with **Calibrate**. If the camera moved, use **Correct shake** too.
2. Choose **Lens & angle**, then **Straight edge**. Drag along an edge that is straight in real life and spans most of the picture, such as the track. The app follows the real edge near your line.
3. Choose **Same length**. Drag across the same thing at both ends of the motion, such as a cart in two frames or two 20 cm sections of a ruler on the track. Use the same two points each time. Longer lengths give a better result.
4. Mark a third length near the middle. Two lengths always come out equal, so the third is what checks the result.

The panel lists each guide before and after. Edges show their remaining bend in pixels. Lengths show their difference from the average. Remove a guide that doesn't fit and draw it again. **Clear** removes the whole correction. Every step can be undone.

An edge alone only fixes the lens. Without the lengths, the scale can still be uneven. Turn on **Grid** under Overlays to see the result: its lines should follow the track and other straight edges in the same plane.

The video and marks stay as filmed. Graphs, tables, fits, CSV and Compare use corrected positions. This works for motion in one flat plane, such as along a track. Objects nearer to or farther from the camera than that plane keep an error in scale. Older builds cannot open a project that uses the correction.

```sh
target/release/tracker-cli straighten tracked.json "/path/to/clip.mov" '{"edges":[{"frame":0,"a":{"x":430,"y":1377},"b":{"x":3780,"y":1326}}],"lengths":[]}' corrected.json
```

## Files and measurements

- Version 2 JSON stores observations, calibration and optional ruler endpoints. Keep the original movie or Tracker archive next to the saved project for automatic relinking. The source fingerprint, dimensions and frame times must match. Measurements remain usable offline.
- Opening a version 1 Rust project or a supported Tracker file imports a new experiment. Use **Open Project** or `target/release/tracker-cli import "/path/to/BallToss.trz" converted.json`. The original stays read-only.
- The importer supports one tab with fixed axes, equal x/y scale, a saved frame duration and independent point masses. A standalone `.trk` opens offline. A `.trz` can supply an embedded MP4, MOV or M4V on Mac. Its video is read through a temporary file for the session. The importer skips view layouts and drawing tools. It rejects moving coordinates, video filters, unsupported track types and multiple tabs. Limits are 16 MiB of XML, 500,000 source frames, 1,024 archive entries and 1 GiB of embedded video.
- The desktop host writes local recovery copies after edits under the app's Application Support directory. Explicit save or close removes the checkpoint. Recovered projects reopen as unsaved copies. The host reconnects a matching built-in tutorial automatically. Other videos require manual relinking. The original project is untouched. See [recovery commands](api/HANDOFF.md#recovery).
- Frame numbers are zero-based in presentation order. Clip bounds are inclusive. Stride preserves the original frame IDs. Upright image coordinates start at the upper left. Analysis uses meters, seconds, a positive upward y axis and counterclockwise radians.
- Changing playback speed leaves experiment time alone. A capture-rate override replaces the entire time axis with uniform spacing.
- Velocity needs three adjacent selected marks and acceleration needs five. Numerical fits skip missing positions. Missing values are JSON `null` or blank CSV cells. Zero is a valid measurement.

## Measurement noise and uncertainty

The `measurements` CLI command and [Mac API](api/HANDOFF.md#measurement-noise-and-uncertainty) offer a separate analysis of each selected object. The ordinary graphs, fits and simulation comparisons continue to use the original measurements. This option does not change a project. The CSV includes raw and filtered derivatives side by side with their units, fit status and available one-standard-deviation estimates.

Use `{}` to estimate tracking jitter from the marks. If you have a measured repeatability from marking the same point several times, pass the per-axis value in source pixels as `position_sigma_px`. The example above assumes 0.5 px. Use `1,2` in place of `1` for two carts with those IDs. The maximum window defaults to 11 consecutive clip steps. The filter narrows the window during rapid changes and keeps raw derivatives if the quadratic model still fits poorly. To forbid fitting across an event, set `break_before` to a sorted list of source frames that begin new segments. Uncalibrated projects report pixels, px/s and px/s².

These estimates describe random localization noise under the model in the [measurement guide](api/HANDOFF.md#measurement-noise-and-uncertainty). They cannot detect systematic tracking offsets, a moving camera or an incorrect slow-motion correction. Supply fractional scale and clock uncertainties when known. Review sharp events against the video. [Test results](research/BASELINE.md#december-17--measurement-noise-and-uncertainty) include a known-acceleration movie and four cart experiments.

## iPhone slow motion

Open a movie as a new video and leave the manual capture-rate override off for mixed-speed footage. The Mac host recognizes certain 30 fps iPhone exports that retain a timed light sensor track. It looks for normal-speed sections at both ends, a single slower middle section and consistent transitions. It estimates measurement time from the changing spacing of the sensor samples. The app keeps all the original video frames and never changes the MOV. For example, in a 4× slowdown, one frame interval represents about 1/120 s in the middle and 1/30 s at normal speed.

Use `target/release/tracker-cli timing "movie.MOV"` to inspect the detected range and compare the first-to-last frame spans. `estimated_iphone_ramp` means the correction applies. `presentation` means the app kept the original video timestamps. The desktop app and `tracker-cli start` store the same time axis in new projects. Opening a saved project preserves its existing time basis. The older `tracker-cli new` command reports the original frame timestamps for decoder diagnostics.

The correction is an estimate. A trimmed or re-encoded movie can lose the evidence needed to reconstruct the ramp. A uniformly slowed clip with a known capture rate can use the manual override in **Clip & timing**. A fixed rate is inappropriate across a mixed-speed export. The app cannot recover missing frames. For precise fits, prefer original camera footage or select frames entirely within a known constant-speed section.

## Build and verify

```sh
npm --prefix frontend run check
npm --prefix frontend test
cargo build --locked -p tracker-desktop
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace --all-targets
```

The Mac media and saved-project tests are opt-in. After building the release CLI and running the commands above, use Python 3 and FFmpeg with ffprobe, libx264 and libx265 to generate disposable test clips. FFmpeg is only a test dependency.

```sh
python3 scripts/check-mac.py --uhd
# Optional mixed-speed check with an export that reports estimated_iphone_ramp
TRACKER_TEST_IPHONE="/path/to/movie.MOV" cargo test --locked -p tracker-desktop mac_iphone_timing -- --ignored
# Check Compare against a saved project with tracked objects, without changing it
TRACKER_TEST_PROJECT="/path/to/lab.json" cargo test --locked -p tracker-desktop --lib mac_simulation_project -- --ignored
# Optional upstream checks with the extracted MP4 and original archive
TRACKER_TEST_TOSS="/path/to/BallToss.mp4" cargo test --locked -p tracker-desktop mac_toss -- --ignored
TRACKER_TEST_ARCHIVE="/path/to/BallToss.trz" cargo test --locked -p tracker-lab --test tracker upstream_archive -- --ignored
```

The script checks timing, pixel hashes after seeking and switching resolutions, rotations, exposure changes, occlusion, a known acceleration, CSV output, stale clicks and tutorial recovery. Omit `--uhd` to skip the 4K60 HEVC cases. To check the embedded app after building the interface, run `cargo run --locked --release -p tracker-desktop --features custom-protocol --example check_webview`. It starts a hidden WKWebView with isolated storage, steps every model in the library, tests Compare, verifies two fits through real IPC and runs the live demos of tutorial chapters 1–14. Native file-picker interactions still need manual testing.

The [original porting plan](PORTING.md) covers scope, architecture and source references. The optional [WebAssembly check](scripts/check-wasm.sh) runs the reference calculation under Node with the Rust `wasm32-unknown-unknown` target. For the interactive browser build, see the [Chromebook preview](#chromebook-preview).
