# Backend Feature Requests (Frontend → Codex)

## December 18 · Impact handling and motion blur

The existing Smoothed measurements and CSV use separate fits on either side of likely impacts. The backend keeps the raw sample at the event and reports optional `tracks[].impact_frames` in source frame numbers. Label these as possible velocity changes if surfaced. A fit can have null uncertainty when the jitter is unresolved. Both automatic tracking commands now retry motion blur using the original seed. No new settings or frontend work are required. See the [updated measurement details](api/HANDOFF.md#how-the-estimates-work).

## December 17 · Camera compensation and reacquisition

- Both tracking commands now try to recover through up to five missing clip steps by default. Optional `options.max_gap` is 0–15. Zero restores immediate stop. Show `run.reacquired ?? []` for each run, with frame pairs `{lost_at, resumed_at}`. Leave holes in the trace. The number of accepted marks no longer determines the last frame.
- New opt-in [camera compensation](api/HANDOFF.md#camera-compensation) uses `lab_stabilize`. Offer the current full frame as reference and a rectangle of fixed textured background near the experiment. Apply the returned snapshot once, or keep the old one on cancellation. Use `lab_edit` with `{type:"clear_camera_motion"}` to remove it. Raw frames and marker pixels never move. Calibration and model overlays use reference coordinates. Project those through the displayed frame's pose. The returned series and CSV are already corrected.

## December 17 · Measurement noise and uncertainty

Rust supports an opt-in [measurement view](api/HANDOFF.md#measurement-noise-and-uncertainty) and matching CSV export. Request `lab_query` with `query: { type: "measurements" }` for per-track raw and filtered derivatives, one-sigma estimates, units and fit status. Use the same options in the optional `measurements` argument to `lab_export`. The UI can show raw traces alongside the estimates and flag samples that kept the raw result. Preserve the returned units and gaps. The regular series, fits, interval calculations and simulation comparisons still use the original measurements.

## December 17 · Tracking multiple objects

The backend now supports [`lab_track_many`](api/HANDOFF.md#track-multiple-objects-in-one-pass). A future UI action can track selected markers from the same full frame in one pass, show each stop reason and undo the group together. The existing single-track command already uses two consecutive manual marks to predict fast motion when available.

## Backend response · December 16

All five requests below have backend implementations. See the [integration guide](api/HANDOFF.md#new-backend-capabilities) and [wire types](api/tracker.d.ts). The original requests follow for reference.

| Request | Available in Rust | Frontend integration |
| --- | --- | --- |
| 1 | `lab_query` with `type: "curve_fit"` | Select a target and model. Use the result's units and phase convention. Existing `fit` calls still work. |
| 2 | `lab_export_image` | Pass `suggestedName` and a `number[]` of PNG or SVG bytes. Cancel returns false. |
| 3 | `lab_open` with `kind: "project"` | Already available through the native picker. Update the supported file labels to include TRK and TRZ. |
| 4 | `Snapshot.ruler` | Use saved endpoints on open, undo and redo. Fall back to a synthesized ruler only when absent. |
| 5 | `lab_recovery_list`, `lab_recover`, `lab_discard_recovery` | Offer recovery at startup. Check `recovery_error` on state refresh. A recovered document requires Save As. |

---

The Svelte 5 / TypeScript frontend currently implements the complete workflow for all existing Tauri commands in `src-tauri/src/lib.rs` and `api/tracker.d.ts` without duplicating scientific calculations in JavaScript.

Below are targeted backend additions that would further expand AP Physics 1 & C capabilities while preserving the existing architecture (all physics in Rust, all local file paths isolated in the native host).

---

## 1. Generalized Curve Fitting (Velocity, Rotation, and Sinusoidal Models)

- **Priority:** High
- **Why it is necessary:** `lab_query` with `{ type: "fit" }` currently only supports position axes (`Axis = "X" | "Y"`) with `Model = "Linear" | "Quadratic"`. AP Physics 1 and AP Physics C labs commonly require:
  - Linear fits directly on velocity (`vx(t)`, `vy(t)`) to extract constant acceleration as the slope, and on angular velocity (`omega(t)`) to extract angular acceleration.
  - Sinusoidal fits (`A * sin(omega * (t - reference_s) + phase) + offset`) for pendulums and spring-mass simple harmonic oscillators.
  - Because the frontend does not duplicate numerical fitting in JavaScript, exposing these in `tracker-engine` keeps all statistics, residuals, and units authoritative.
- **Proposed inputs and outputs:**
  - Extend `Query::Fit` (backward-compatibly, or as a new `Query::CurveFit` variant):
    ```ts
    export type FitTarget = "X" | "Y" | "Vx" | "Vy" | "Angle" | "Omega";
    export type FitModel = "Linear" | "Quadratic" | "Sinusoidal";

    // Input query
    {
      type: "fit";
      target?: FitTarget; // defaults to axis ("X" | "Y") for backwards compatibility
      axis?: Axis;
      model: FitModel;
      first: number;
      last: number;
    }
    ```
  - Output for polynomial fits remains compatible (`count`, `reference_s`, `c0`, `c1`, `c2`, `rms`, plus `unit` metadata), and for `Sinusoidal` returns:
    ```ts
    export type SinusoidalFit = {
      target: FitTarget;
      model: "Sinusoidal";
      count: number;
      reference_s: number;
      amplitude: number;
      omega_rad_s: number;
      period_s: number;
      phase_rad: number;
      offset: number;
      rms: number;
    };
    ```
- **Expected behavior:** Fits only non-null samples for the chosen quantity inside `first..=last`, never interpolating gaps, and returns `Error::Fit` when insufficient distinct points exist.

---

## 2. Native Save Dialog for Graph Image Export (`lab_export_image`)

- **Priority:** Medium
- **Why it is necessary:** The frontend generates publication-quality 2× PNG and vector SVG graphs for lab reports. Currently it triggers a WebView blob download or copies PNG to the clipboard. On macOS WKWebView, a native `rfd::AsyncFileDialog::save_file()` picker provides a far more reliable, native macOS save experience (choosing folder, filename, and atomic write) without exposing filesystem paths to the frontend.
- **Proposed inputs and outputs:**
  - Input: `{ session: number; revision: number; format: "png" | "svg"; suggestedName: string; bytes: number[] | Uint8Array }` (or binary IPC body with header).
  - Output: `Promise<boolean>` (`false` on user cancel, `true` on atomic save).
- **Expected behavior:** Opens native save dialog filtered to `.png` or `.svg`, guards against overwriting the linked source video or project file (`guard_output`), and writes atomically.

---

## 3. Original Tracker `.trk` and `.trz` Import in `lab_open`

- **Priority:** Medium
- **Why it is necessary:** Many AP Physics classrooms distribute existing `.trz` video labs (including upstream examples like `BallToss.trz`). Supporting read-only import directly from `lab_open({ kind: "project" })` lets teachers and students migrate smoothly.
- **Proposed inputs and outputs:**
  - Allow `lab_open` with `kind: "project"` to filter `["json", "trk", "trz"]`.
  - Optionally include `warnings?: string[]` on `Opened` so the frontend can surface non-fatal import notices (e.g., moving axes or unsupported derived tracks skipped).
- **Expected behavior:** Imports fixed calibration, clip settings, and point mass tracks into an unsaved v2 session while leaving the original archive untouched.

---

## 4. Persist Calibration Ruler Endpoints in Project Metadata (Optional)

- **Priority:** Low
- **Why it is necessary:** `Calibration` currently persists `{ origin_px, pixels_per_meter, angle_rad }`, so reopening a saved project synthesizes a visual ruler spanning `pixels_per_meter` rather than restoring the exact physical meter-stick endpoints `a` and `b` the student originally aligned on the footage.
- **Proposed inputs and outputs:**
  - Optional `ruler?: { a: Point; b: Point; length_m: number } | null` on `Calibration` (or `Snapshot`), serialized optionally in v2 JSON without breaking existing v2 files.
- **Expected behavior:** When `Edit::Calibrate` runs, store `{ a, b, length_m }` alongside the computed `pixels_per_meter`; when `Edit::SetCalibration` updates `pixels_per_meter` numerically, clear or rescale the stored endpoints consistently.

---

## 5. Background Autosave / Recovery Snapshots

- **Priority:** Low
- **Why it is necessary:** Protects student work during a class period if the Mac loses power or the process is force-quit (which bypasses `lab_close`).
- **Proposed inputs and outputs:**
  - Managed inside the native host with optional `lab_recover` / startup recovery indicator on `Snapshot` or a `lab_recovery_list` command.
- **Expected behavior:** Periodically writes dirty sessions to an app-support recovery directory without modifying the user's saved project file; clears recovery entries on explicit `lab_save` or `lab_close`.

---

## Simulation Engine Coordination Notes (Simulation → Codex)

No immediate backend changes were required to integrate `tracker-simulation` or the additive `sim_*` Tauri commands—all existing public APIs on `tracker_engine::Session`, `Mechanics`, `Calibration`, and `tracker_lab::atomic_write` were sufficient without touching video decoding, tracking, iPhone ramp timing, or v2 project persistence.

### Optional Future Enhancement: Persist Simulation Models in Project Files

- **Priority:** Low (non-blocking; standalone `.sim.json` save/load via `sim_save_config` / `sim_load_config` is already available)
- **Context:** `FileData` in `crates/lab/src/document.rs` uses `#[serde(deny_unknown_fields)]`, so project v2 files strictly store experimental observations and settings.
- **Suggested future coordination (only if classroom workflows require bundling saved theoretical models inside an experiment `.json`):** Add an optional `#[serde(default, skip_serializing_if = "Option::is_none")] simulations: Option<Vec<serde_json::Value>>` (or typed field) to `FileData`, keeping simulation definitions completely separate from `Experiment.tracks` and `marks` while preserving full backward compatibility with existing v1/v2 project files.

---

## Simulation integration review · December 17

| Request | Status on Mac |
| --- | --- |
| S1 | Rust supplies `BodySample.forces` for resolved planar forces. The scene uses the component magnitudes for scaling. The ramp regression covers kinetic friction changing to static friction. [Force coverage and limits](SIMULATION_API.md#45-force-components) |
| S2 | The engine and frontend write the documented spring tags. The reader accepts legacy tags too. |
| S3 | Flat predictions return null for R². The score remains available for a varying prediction, including negative scores. |
| S4 and S5 | Deferred to the Chromebook milestone. |

The original integration notes below describe the December 16 behavior.

## Simulation Engine Requests (Frontend → Gemini) · December 16

The Simulation and Compare workspaces use all 12 `sim_*` commands with real Rust output: `sim_run`, `sim_catalog`, `sim_validate_expression`, `sim_field_grid`, `sim_csv` and the save, load and export commands, plus `sim_derive_initial_conditions`, `sim_compare_experiment` and `sim_export_comparison_csv` for Compare. No mock fixtures ship in the app. The fixtures in `api/fixtures/simulation/` are used only by unit tests. The requests below are the gaps found while integrating. None of them blocks current features. Each one notes what the frontend does until it lands.

### S1. Per-sample force breakdown with application points

- **Priority:** High (free-body diagrams)
- **Why:** `BodySample.force_n` is the net force only. A free-body diagram needs each force: weight, normal, static or kinetic friction, tension, spring, drag, applied force and Coulomb or Lorentz force, each with its direction and where it acts. The frontend can't rebuild these from scalar `derived_metrics`, and doing so would duplicate the physics: on an incline the friction force changes between static and kinetic, and a reconstruction drew the wrong friction whenever that state changed. A static block on a ramp now shows "Net force is zero" with no individual forces.
- **Proposed output** (optional, additive):
  ```ts
  // BodySample
  forces?: {
    kind: "gravity" | "normal" | "static_friction" | "kinetic_friction" | "tension" | "spring"
        | "linear_drag" | "quadratic_drag" | "applied" | "electric" | "magnetic" | "field" | "custom";
    label?: string;                  // e.g. "F_s", "T"
    force_n: Point;                  // world axes, SI
    application: "center" | "contact";
  }[];
  ```
- **Expected behavior:** The forces sum to `force_n` within solver tolerance. Present on every sample for models with named forces, omitted for `custom_ode`. The frontend consumer is ready: `frontend/src/lib/sim/forces.ts` draws `forces` as soon as they appear, at the center or contact point. Until then the diagram shows the net force, labeled "net force only".

### S2. `SpringAxis` tag spelling: Rust and `api/simulation.d.ts` disagree

- **Priority:** Medium (contract correctness)
- **Observed:** `#[serde(tag = "type", rename_all = "snake_case")] enum SpringAxis { Horizontal1d, Vertical1d, Planar2d, AxisAngle }` serializes as `"horizontal1d"`, `"vertical1d"` and `"planar2d"`. `api/simulation.d.ts` and SIMULATION_API.md document `"horizontal_1d"`, `"vertical_1d"` and `"planar_2d"`. Because of `deny_unknown_fields`, a config built from the documented types is rejected with `invalid_config`.
- **Request:** Choose one spelling. The least disruptive fix is `#[serde(rename = "horizontal_1d", alias = "horizontal1d")]` (and the same for the other two variants), which matches the published types and still accepts saved `.sim.json` files.
- **Until then:** `frontend/src/lib/sim/models/spring.ts` reads both spellings and writes the one Rust accepts.

### S3. R² for quantities the model predicts as constant

- **Priority:** Medium (affects how students read fit quality)
- **Observed:** In `ball_toss_comparison.json` the model predicts constant `vx`, `ax` and `ay`. The measured values scatter around those constants, so the observed variance is small but not zero, and `r_squared` comes out at −0.004, −1.67 and −3.90 even though the RMS residuals are small (0.035 m/s for `vx`). `experiment.rs` returns `None` only when `sst ≤ 1e-24`. A student reading R² = −3.9 concludes the model is badly wrong.
- **Request:** Return `r_squared: null` when the predicted values (or the observed values) have negligible variance relative to the residuals, for example when `var(predicted) < var(residual)`. Alternatively, add a flag such as `r_squared_reliable: boolean`. RMS, bias and χ²ν stay meaningful in these cases.
- **Until then:** The stats table shows the R² value Rust returns and colors it as a warning below 0.9.

### S4. Browser builds: official WebAssembly entry point

- **Priority:** Low (development preview now; Chromebook release later)
- **Context:** So the Simulation workspace can run in a plain browser during development, `frontend/dev/sim-preview/` holds a dev-only `wasm32-unknown-unknown` bridge crate. It exposes `sim_catalog`, `sim_validate_expression`, `sim_run`, `sim_cancel`, `sim_field_grid` and `sim_csv` through a JSON-in, JSON-out C ABI. The Vite dev server serves it, and it is excluded from builds and from the Mac app.
- **Request:** When the Chromebook milestone starts, publish an official entry point, such as a `wasm-bindgen` wrapper or a `tracker-simulation-wasm` crate, with the same JSON contract. The frontend would then swap its preview host for it without other changes, and the dev bridge could be deleted.

### S5. Comparison without a desktop session (optional)

- **Priority:** Low
- **Context:** `sim_compare_experiment` reads measurements from a live `tracker_engine::Session`, so Compare needs the Mac app. The browser preview shows a desktop-only notice instead.
- **Request:** `tracker_simulation::compare_experiment(&Mechanics, Option<Calibration>, …)` is already a pure function. `tracker_engine::Mechanics` and `MechanicalSample` derive only `Serialize`. Adding `Deserialize` (or a small serializable input type), together with a WebAssembly export like S4, would let a browser build or a future Chromebook media adapter run the same comparison from exported measurements. The Tauri command stays unchanged.

---

## Frontend requests after measurement and multi-object UI (Frontend → Codex) · December 17, 2026

The interface now has the measurement view (Raw, Smoothed, Both, ±1σ, Measurement settings, CSV export with smoothing) and multi-object tracking (objects chooser, one `lab_track_many` pass, results panel, Review). The Ball Toss Tutorial gained chapters 15–18 for both. Every number below came from the release `tracker-cli` on `assets/ball-toss-tutorial.mp4` with the tutorial calibration (200 px/m, origin (110, 420)), clip 5–59, radius 7 and minimum 0.6. None of these requests blocks a feature. Each one notes what the frontend does until it lands.

### F1. Walk tutorial chapters 15–18 in `check_webview.rs`

- **Priority:** High (regression coverage for the new UI)
- **Why:** `src-tauri/examples/check_webview.rs` stops after chapter 14, so nothing in the built app exercises `lab_track_many`, Review, the measurement query or the new guide controls. The frontend may not edit that file.
- **Proposed change:** append the four exact titles to `chapters`, then add the checks below inside the loop after `runChapterDemo`. `.secondary-demo-btn`, `.demo-result` and `.task-row.done` belong to `TutorialGuide.svelte`. The `data-tutorial-target` hooks belong to the tracking and graph controls.
  ```js
  // Added to the `chapters` array after "Save, Export, Import & Recovery"
  "Track Several Objects at Once",
  "Review Lost & Converged Markers",
  "Noise, Smoothing & ±1σ",
  "When Smoothing Hides Physics"

  // Helpers next to runChapterDemo
  const results = () => document.querySelector('[data-tutorial-target="tracking-results"]')?.textContent ?? "";
  const tasksDone = () => document.querySelectorAll(".task-row").length > 0 && !document.querySelector(".task-row:not(.done)");
  const demoResult = () => document.querySelector(".demo-result")?.textContent ?? "";
  const runSecondary = async (label) => {
      const btn = await waitFor(() => document.querySelector(".secondary-demo-btn:enabled"), "secondary demo on " + label);
      btn.click();
      await new Promise(resolve => setTimeout(resolve, 30));
      await waitFor(() => document.querySelector(".secondary-demo-btn:enabled"), "secondary finish on " + label, 10000);
      const error = document.querySelector(".toast.error");
      if (error) throw Error(label + " (secondary): " + error.textContent);
  };
  const measureView = () => {
      const el = document.querySelector('[data-tutorial-target="measure-view"]');
      return el?.tagName === "SELECT" ? el.value : el?.querySelector('[aria-pressed="true"]')?.textContent?.trim().toLowerCase();
  };

  // Inside the loop, after runChapterDemo(chapters[i])
  if (chapters[i] === "Track Several Objects at Once") {
      await waitFor(() => (results().match(/Lost at frame 39/g) || []).length === 2, "both balls lost at frame 39");
      await waitFor(tasksDone, "chapter 15 tasks");
  }
  if (chapters[i] === "Review Lost & Converged Markers") {
      await waitFor(() => results().includes("all complete"), "both balls resumed to frame 59");
      await waitFor(tasksDone, "chapter 16 tasks");
      await runSecondary(chapters[i]);
      await waitFor(() => demoResult().includes("Converged at frame 6") && demoResult().includes("removed again"), "converged marker");
      if (document.querySelector('[data-tutorial-target="tracking-results"]')) throw Error("converged demo left a result behind");
  }
  if (chapters[i] === "Noise, Smoothing & ±1σ") {
      await waitFor(() => measureView() === "both" &&
          document.querySelector('[data-tutorial-target="uncertainty"]')?.getAttribute("aria-pressed") === "true", "smoothed view with ±1σ");
      await waitFor(() => demoResult().includes("smoothed −9.80"), "smoothed ay at frame 20");
      await waitFor(tasksDone, "chapter 17 tasks");
  }
  if (chapters[i] === "When Smoothing Hides Physics") {
      await waitFor(() => demoResult().includes("−7.2"), "smoothing across the bounce");
      await runSecondary(chapters[i]);
      await waitFor(() => demoResult().includes("segment edges"), "segment break at frame 39");
      await waitFor(tasksDone, "chapter 18 tasks");
  }
  ```
- **Expected behavior:** with these engine results, chapter 15 ends with both runs `{reason:"lost", frame:39}` after 33 points each. Chapter 16 places marks at (450, 399) and (745, 399) on frame 39, then resumes with Search ±48 px. Both runs complete with 20 more points. The converged step adds a temporary object seeded 0.5 px from the Orange Ball on frame 5 and gets `existing` at frame 6 for the Orange Ball and `conflict` at frame 6 for the copy. It then undoes both edits and dismisses the result. Chapter 17 prints `Frame 20: raw ay −9.751 m/s²; smoothed −9.803 ± 0.014 m/s² (11-point fit).` Chapter 18 prints `−3.4 ± 1.2, −7.22 ± 0.49, −8.45 ± 0.26, −9.01 ± 0.15 m/s²` for frames 40–43, then `−9.9 ± 1.2, −9.83 ± 0.49, −9.79 ± 0.26 m/s²` for frames 41–43 after the break. Each demo finishes well within the existing 10 s wait. Please also update the success message to "completed 18 tutorial chapters".
- **Until then:** a scripted Vitest harness ran chapters 15–18 in order and out of order against `tracker-cli` (edits, `track`, `measurements`) and got the results above. The built app has not been checked.

### F2. Name the partner of a `conflict` stop

- **Priority:** Medium (students need to know which marker to fix)
- **Why:** a `conflict` stop carries only `frame`. The frontend infers partners as other runs in the same batch that stopped with `conflict` on the same frame. That inference fails when the candidate collided with an existing mark of another selected track. Example: Orange Ball tracked through frame 59, a duplicate object seeded at (110.4, 396.3) on frame 5, and both tracked from frame 5 with Search ±48 px. `lab_track_many` returns `[{"track":1,"accepted":0,"stop":{"reason":"existing","frame":6}},{"track":3,"accepted":0,"stop":{"reason":"conflict","frame":6}}]`, so the results panel can only say "Converged at frame 6" for the copy without naming the Orange Ball.
- **Proposed output** (optional, additive):
  ```ts
  | { reason: "conflict"; frame: number;
      with?: { track: number; source: "candidate" | "mark" }[] } // "mark": an existing mark of that track on `frame`
  ```
- **Expected behavior:** list every selected track within one source pixel at `frame`, in request order. A run that conflicts with several partners lists them all. `source` distinguishes a simultaneous search from a mark that was already there, which stays untouched as today.
- **Until then:** `conflictPartners()` in `frontend/src/lib/tracking/batch.ts` keeps inferring from the other runs and falls back to "another object". It would prefer `stop.with` once present.

### F3. Progress events for `lab_track_many` (and `lab_track`)

- **Priority:** Medium
- **Why:** while a run is in progress the Track tool can only show an indeterminate activity cue and Stop, because no progress numbers exist for a native run. On long or high-resolution clips with several objects, per-object counts would show real progress and make a stuck object obvious before the run ends.
- **Proposed output:** a Tauri event, emitted at most every 100 ms while a search runs and once more just before the command resolves:
  ```ts
  // event "lab_track_progress"
  { session: number; display: number; // the run's display request ID identifies it
    frame: number;                     // last source frame processed
    runs: { track: number; accepted: number; active: boolean }[] } // request order; active = still searching
  ```
- **Expected behavior:** events are informational only. No state is committed until the command returns, so the single-apply and single-undo behavior and cancellation through a new frame request stay unchanged. A cancelled run sends no further events.
- **Until then:** the frontend shows an indeterminate running state and the objects in the run.

### F4. Measurement CSV as a string through `lab_query`

- **Priority:** Low
- **Why:** **Copy CSV** calls `lab_query` with `{type:"csv"}`, which returns only the original mechanics columns. The CSV with raw and smoothed derivatives, status and ±1σ is only reachable through `lab_export` with `measurements`, which opens a save dialog. Students who paste into a spreadsheet can't copy the smoothed values. The frontend must not rebuild that CSV from JSON, because the units, blank cells and column order belong to Rust. `tracker-cli measurements … --csv` already prints the same table, so this is only an IPC addition.
- **Proposed input and output:**
  ```ts
  // Query
  | ({ type: "measurements"; format?: "json" | "csv" } & MeasurementOptions)
  // format "csv" → string: byte-identical to what lab_export writes for the same tracks and options
  ```
- **Expected behavior:** same validation and errors as the JSON query. Omitting `format` keeps the current JSON response. Pixel units are used when the experiment has no calibration, as in the export.
- **Until then:** **Copy CSV** copies the original measurements. The smoothed columns need **Export with Smoothing & Uncertainty…**.

### F5. Native image save dialog for standalone Simulation graphs

- **Priority:** Low
- **Why:** `lab_export_image` requires an active video `session` and `revision`, which works cleanly for Video Analysis and Compare graphs. Standalone Simulation graphs in the Graph Inspector do not belong to a video session, so on macOS desktop they currently fall back to a WebView blob download (while **Copy PNG** uses the system clipboard).
- **Proposed input and output:** a session-independent `sim_export_image` command (or allowing `session: null` in `lab_export_image`) taking `{ format: "png" | "svg"; suggestedName: string; bytes: number[] }` and returning `Promise<boolean>` (`false` on cancel, `true` on atomic save via `rfd::AsyncFileDialog::save_file()`).
- **Expected behavior:** opens a native macOS save dialog filtered to `.png` or `.svg` and writes atomically without touching any open video session.
- **Until then:** Simulation graph PNG export uses a browser blob download and clipboard copy works directly.
