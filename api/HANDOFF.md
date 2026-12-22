# Mac frontend handoff for Gemini Neon in AGY

Build the Svelte and TypeScript interface in `frontend/`. Codex handles the Rust engine, native video, project files and [Tauri commands](../src-tauri/src/lib.rs). Use [tracker.d.ts](tracker.d.ts) for the existing API. If a workflow needs a new command or field, flag it for Codex with the input and result the interface needs.

## First lab

Start with the built-in ball toss. Show the position table and a graph of vertical position against time, with a shared frame selection. Fit frames 2–12 and check that the displayed acceleration is about −10.269 m/s². This works without a video file.

Then let a student open a Mac video, set a scale, mark the ball frame by frame, undo a mistake, fit the flight, save, reopen and export the results. Keep the first pass focused on this Mac workflow.

## Start the host

Build the Svelte and TypeScript app under `frontend/` with Vite. The desktop adapter needs `@tauri-apps/api` v2. Start Vite at `http://127.0.0.1:5173` with a strict port, then run `cargo run --locked -p tracker-desktop` from the workspace root. The host checks for `frontend/package.json` and a running server before launching. For an offline local app with the interface embedded, run `python3 scripts/build-mac.py`. The build icon is temporary.

Keep Tauri imports in the host adapter. [tracker.d.ts](tracker.d.ts) specifies inputs, outputs and nullability. The declarations mirror Rust by hand. Commands reject with an error string. Top-level command arguments follow Tauri camelCase, including `saveAs`. Nested fields follow Rust snake_case. The file dialogs return null on cancel, except CSV export returns false. Never send a local path to a command.

```ts
import { invoke } from "@tauri-apps/api/core";
import type { LabInvoke } from "../../api/tracker";

const lab: LabInvoke = (name, args) => invoke(name, args);
const example = await lab("lab_open", { kind: "example" });
if (example) {
  const { session, history } = example.state;
  const fit = await lab("lab_query", {
    session, revision: history.revision, tracks: [1],
    query: { type: "fit", axis: "Y", model: "Quadratic", first: 2, last: 12 }
  });
  console.log(2 * fit.c2_m_s2); // about -10.269 m/s²
}
```

The example includes 13 timestamps and 11 saved marks. It can drive plots, fits and tables without a video. To test energy, momentum and automatic tracking scores offline, open a copy of [ball-toss-tracked.json](../research/ball-toss-tracked.json) with `kind: "project"`. For actual frame requests open a video or relink the original ball-toss MP4.

### Interactive tutorial

Use `lab_open` with `kind: "tutorial"` for the 60-frame synthetic movie. The first track is Orange Ball. Saved or recovered experiments referencing this exact movie automatically regain access to its frames. The guide's open state and chapter number are UI state.

The December 16 backend update affects two parts of the interface.

- In `recoverSession`, inspect `opened.state.linked`. For a linked recovery, request the initial full frame as in `open` and omit the offline message. Currently the first step or scrub may be necessary to show the image.
- In chapter 10, distinguish the net impulse shown by the interval tool from the force of the bench integrated over the interval. From frames 36–41 with a 0.25 kg ball, the vertical net impulse is about +1.87 kg·m/s. The bench contributes about +2.28 kg·m/s after accounting for the downward gravitational impulse of −0.41 kg·m/s. The kinetic energy change is about −2.06 J.

## New backend capabilities

The five requests in [BACKEND_REQUESTS.md](../BACKEND_REQUESTS.md) are implemented on the backend. The existing position fit and other commands still work. All nested field names below use the wire format from [tracker.d.ts](tracker.d.ts).

### Curve fitting

Use the new `curve_fit` query for position, velocity, unwrapped polar angle or angular velocity. The original `fit` query keeps its previous units and fields and adds `statistics`. This example uses the current session ID and revision.

```ts
const fit = await lab("lab_query", {
  session, revision, tracks: [1],
  query: { type: "curve_fit", target: "Vy", model: "Linear", first: 2, last: 12 }
});
if (fit.model === "Linear") console.log(fit.c1, fit.slope_unit);
```

- Targets are `X`, `Y`, `Vx`, `Vy`, `Angle` and `Omega`. Use the returned `unit`, `slope_unit` and `curvature_unit`. The series defines which samples are available. Only non-null samples inside the inclusive selection participate. Keep an angle fit within one continuous unwrapped segment.
- For `Linear` and `Quadratic`, set u = t − reference_s. The model is c0 + c1 u + c2 u². The slope at the reference time is c1. A quadratic also gives `second_derivative` = 2c2. A linear fit on Vy in the example yields −10.2720 m/s² from nine velocities. A quadratic fit on Y yields −10.2690 m/s² from eleven positions.
- RMS is in the target's units. R² is null for constant data. Standard errors assume equal, independent errors and exclude timing and calibration uncertainty. Differentiated points can share measurements, so report those standard errors as estimates conditional on the model. They are null with zero residual degrees of freedom.
- `Sinusoidal` uses offset + amplitude × sin(omega_rad_s × u + phase_rad), referenced to the first valid sample. It returns frequency in Hz and period in seconds. Require eight valid samples spanning a cycle. Optional `min_hz` and `max_hz` narrow the search. The minimum must be at least 1/span and the maximum strictly below 0.5 divided by the longest gap between valid samples. Flag `at_search_limit` for review. On very long clips, narrow the frequency range or fit interval if the search exceeds the computation budget.

### Automatic fits

`{ type: "auto_fit", target, first, last }` describes the selected frames as a sequence of simple motions. Several `tracks` give one fit of their center of mass, so send one query per object to compare objects.

- Each segment has a `motion`, its source frames, `start_s` and `end_s`, and an ordinary `fit` in the same format as `curve_fit`. Evaluate it only between the segment's times. Segments that meet share a time.
- `motion` always describes the object itself. Constant acceleration is a quadratic `fit` for `X` and a linear one for `Vx`. Every target of the same axis is derived from one fit of the positions.
- `jump` is the sudden change of velocity (angular velocity for `Angle` and `Omega`) at the start of a segment, or null when the motion continues smoothly or follows a long gap.
- For `Vx`, `Vy` and `Omega`, RMS and R² leave out the first and last frame of each segment, whose finite differences mix two motions.
- A standard error uses that segment's own marks, widened for errors that persist from frame to frame. It does not include calibration or timing. It is null when there are too few marks.
- At least five marks are needed. Marks separated by more than 15 typical steps are described separately. Angles are separated at every missing mark.

### Native graph export

Pass a flat array of bytes from `Array.from(new Uint8Array(await pngBlob.arrayBuffer()))` or `Array.from(new TextEncoder().encode(svg))`. The host accepts static PNG or self-contained SVG up to 16 MiB. Use a basename with the appropriate extension. Cancel returns false. The host checks the revision again after the dialog and writes atomically.

```ts
const saved = await lab("lab_export_image", {
  session, revision, format: "svg", suggestedName: "Ball toss.svg",
  bytes: Array.from(new TextEncoder().encode(svg))
});
```

### Tracker projects and rulers

The existing `lab_open` project picker includes JSON, TRK and TRZ. An import opens unsaved, and Save As writes a separate JSON experiment. Standalone TRK imports ignore external video paths. For TRZ, keep the original archive next to the JSON or relink the original archive. Unsupported coordinate systems, filters and track types return errors. View layouts and annotation tools are omitted.

Read `snapshot.ruler` on open and after edits, including undo and redo. Prefer the saved a, b and length_m when present. An axes-only edit keeps the endpoints. A numerical scale change or removing calibration clears them. A new `calibrate` edit replaces them.

### Recovery

On startup call `lab("lab_recovery_list", {})`. Entries include an opaque ID, source basename when available, last write time in Unix milliseconds, track count and mark count. Live documents are excluded. Offer to restore or discard each entry.

- `lab("lab_recover", { id })` returns a normal `Opened` with an unsaved copy. Offer Save As and, for offline copies, relinking. Two windows cannot recover the same copy at once.
- `lab("lab_discard_recovery", { id })` deletes that inactive copy. Request explicit confirmation first.
- The first edit triggers a checkpoint on the document worker. Subsequent writes are spaced about three seconds apart while edits continue. A busy worker can delay the write. Check `snapshot.recovery_error` on subsequent calls and suggest a manual save if set. Saving, returning to a clean revision or closing explicitly clears the checkpoint. Recovery preserves observations and settings, excluding video bytes and undo history.

## Workflow

1. **Open** with `lab_open` using `video`, `project`, `tutorial` or `example`. Keep the returned media timeline once per session. Replace state from each successful command. A new video starts uncalibrated with track 1. Allow point placement before calibration. A project can open offline for numerical analysis. Offer `lab_relink` when `linked` is false.
2. **Seek** with `lab_frame`. Use a strictly increasing positive u32 request number per session. Request `proxy` while scrubbing and `full` when settled. A later request supersedes old requests. Ignore the rejection `superseded`. When a new request starts, immediately disable marking until its full response has been drawn.
3. **Calibrate** with `lab_edit` and a `calibrate` edit containing ruler endpoints, measured length in meters, origin in image pixels and a counterclockwise angle in radians. Supply the displayed request ID in `display`. For numerical changes to existing axes or scale use `set_calibration`. The image y axis points down. World y points up.
4. **Mark** with `lab_edit`, `edit: {type:"place", track, frame, pixel}` and the exact displayed request ID in `display`. Repeating a frame moves its mark. Advance by stride only after a successful edit, stopping at the inclusive end. Never mark intermediate frames. Send one edit on drag release. Point corrections remove the automatic score. `erase` removes one mark. `clear` removes all marks in the track, including outside the visible clip.
5. **Review** with `lab_query` for the latest revision. Pass one track ID for ordinary measurements. For multiple tracks set a positive mass in kg for each, then pass all selected IDs for center-of-mass motion, total momentum, total kinetic energy and angular momentum about the chosen origin. Missing samples are null. Leave gaps in the graph.
6. **Save** with `lab_save`. Use `saveAs: false` for a normal save. New documents still open a picker. Projects contain measurements, a video basename and a fingerprint. Store the source alongside the project for automatic relinking. `lab_export` writes the selected measurements to CSV. The UI renders the graph and can use `lab_export_image` for the native save dialog.
7. **Close** via `lab_close`. Intercept tab/window close and prompt to save, discard or cancel if dirty. Use `discard: true` only after explicit discard. The main window has permission to listen for close events, prevent closure while prompting and destroy the window once every document is closed. The command checks for unsaved work, but quitting the process bypasses it. Recovery copies protect recent edits during unexpected exits.

Serialize edits per session and pass the last returned `history.revision`. Undo and redo also increment it. On `stale_revision`, refresh with `lab_state`. Do not retry a mark silently. Ignore outdated query results by comparing the revision that was requested with current state. A user may have switched tabs by the time a request completes.

## Binary frame contract

A `lab_frame` response is an ArrayBuffer. Read five little-endian unsigned 32-bit integers followed by packed RGBA8.

| Offset in bytes | Field |
| ---: | --- |
| 0 | Session ID |
| 4 | Request ID |
| 8 | Source frame number |
| 12 | Returned image width |
| 16 | Returned image height |
| 20 onward | RGBA pixels in upright row order |

Check identity and byte length before drawing. The full-resolution width and height are in `media`. A proxy is at most 960 pixels on its longest edge. Map the displayed image rectangle back to source pixels using the actual letterboxed bounds and zoom. Do not reapply camera rotation or multiply CSS coordinates by the display scale twice. A proxy or pending request cannot authorize a mark. On `stale_frame` or `frame_pending`, request the desired full frame.

## Assisted tracking

Start from an existing point on a full frame. Call `lab_track` with its displayed request ID and `options`. An example for the sample ball is `{"track":1,"start":2,"end":12,"radius":7,"search":68,"minimum":0.58}`. Radius is the template half-width in pixels (2–48). Search is the maximum offset per axis around the predicted location (2–128). Minimum is a match threshold (0.01–1). Scores measure relative image agreement and separation from competing matches.

To help with fast motion, mark the same feature manually on two consecutive clip steps. Start the run on the second one. The predictor uses their displacement and elapsed measurement time, including changes in iPhone cadence. A gap or an automatic mark in that pair starts the search at the seed with zero initial velocity.

Tracking never replaces existing marks. All accepted points in a run are a single undoable edit. Read `state.tracks[].automatic` for the accepted scores. Request another frame to cancel a running search. Cancellation discards the partial run. Start a new run from a corrected manual mark. The fixed template works best for a distinct, consistently sized feature. A failed RGB match triggers a brightness and contrast retry in the same search region. The retry requires both the configured minimum and a score of at least 0.72. Scores describe match quality and separation from competitors. They have no statistical confidence interpretation.

If the normal searches fail on a moving marker, Rust tries three exposure lengths along the predicted direction of travel. It uses a padded copy of the original seed. This retry requires a distinct peak near the prediction with a score of at least max(minimum, 0.8). It needs a pixel of predicted travel and room around the seed. With two accepted steps and established motion, a candidate farther from the prediction than both the template diameter and 2.25 times the predicted displacement is rejected. This allows a full reversal while limiting jumps to a similar object.

Both tracking commands accept optional `max_gap` per marker. The default is five missing sampled steps. Zero stops on the first loss. Values above 15 are rejected. After a miss the tracker uses elapsed measurement time, checks a tighter motion gate and requires two consecutive matches scoring at least max(minimum, 0.75). Unconfirmed candidates are discarded. A return never fills invisible steps. A failed recovery reports the first loss. A conflict still stops the affected searches immediately.

Show the optional `reacquired` list on each run, e.g. `[{"lost_at":12,"resumed_at":16}]`. Each pair contains source frame IDs. Draw a gap from the first missed step through the last step before the return. Offer review at the first returning point. For navigation use the actual returned marks and clip stride. Adding `accepted` to the start frame can land on the wrong frame.

For high-resolution images a second fixed template covers a larger area using pooled pixels, with a color-based retry when the original color pattern is distinctive. At 3840 × 2160 and radius 7 the extra template samples a 45 × 45 patch. The requested search radius still bounds possible center positions in original pixels. A mark well inside a colored sticker can work even if the fine template contains only one color.

### Track multiple objects in one pass

For a collision lab, let the user choose tracks with seeds on the same displayed full frame. Send one `lab_track_many` command for 1–16 distinct tracks. Each can have its own end, radius, search and threshold. Keep `lab_track` for the existing single-track workflow.

```ts
const { state, runs } = await lab("lab_track_many", {
  session, revision: history.revision, display,
  options: [
    { track: 1, start: 5, end: 59, radius: 7, search: 68, minimum: 0.6 },
    { track: 2, start: 5, end: 59, radius: 7, search: 48, minimum: 0.6 }
  ]
});
```

Apply `state` once. Each entry in `runs` has `{ track, accepted, stop }` in request order. A lost marker or an existing mark stops only that track. If two candidates are within one source pixel of each other, both stop before that frame with `{ reason: "conflict", frame }`. If a candidate conflicts with an existing mark on another selected track, that mark stays untouched. Prompt for manual review at the reported frame. The check cannot detect every identity swap during occlusion.

All accepted points share one undo step. When no points were added the revision stays unchanged. Requesting a new frame cancels the group. A cancelled group returns zero accepted points for every track. Invalid options or decoder errors reject the command without committing any points.

## Camera compensation

Start on a full frame, preferably the calibration frame. Omit `region` to follow the whole picture, which is the usual choice. Otherwise pass a stationary textured box in that frame, as wide as the motion and at its distance from the camera. Request another frame to cancel. A cancelled scan returns null. Apply the returned snapshot once on success. The scan is a single revision with undo, redo, recovery and project persistence. The scan covers the full movie so changing clip boundaries or stride does not invalidate it.

```ts
const state = await lab("lab_stabilize", {
  session, revision: history.revision, display,
  options: { reference: currentFrame, region: { x: 220, y: 1430, width: 2700, height: 328 } }
})
```

- The reply also has `camera_steady`, the typical share of background details that moved together. Below 0.45 most of the area moved on its own, so suggest a different one. It is not an accuracy score. `camera_motion.region` keeps the box that was used.
- `state.camera_motion` is absent when off. Use `lab_edit` with `{type:"clear_camera_motion"}` to switch it off. Existing marks remain unchanged.
- `poses[frame]` maps **reference pixels to displayed pixels**. A pose applies a clockwise rotation in y-down image space, then a uniform scale, then translation. With c = cos(angle_rad), s = sin(angle_rad), use x′ = dx + scale × (c x − s y), y′ = dy + scale × (s x + c y).
- A null pose leaves measurements blank. Show a warning and omit reference overlays on that frame. Fewer than 90% accepted frames rejects the whole scan. Suggest a stationary, high-detail region at the depth of the experiment.
- The origin, axes, ruler and simulated overlay points are in reference coordinates. Apply the current display pose once to those overlays. The original movie and `Track.marks` already use image coordinates. Keep user placements in source pixels. Use the reference frame for ruler calibration. Direct `set_calibration` values must also be in reference coordinates.
- Query results and CSV already include compensation. An experiment saved before this feature has no known calibration frame ID. Ask the user to select the original calibration frame or recalibrate there. A changed reference reinterprets the same calibration. Existing one-sigma estimates exclude uncertainty in the camera fit.

## Lens and camera angle

`calibration.view` maps the reference picture to a flat, square-on one. It is absent when off. The engine derives it from `state.view_guides`: traced edges and repeated lengths. A calibration must exist first.

```ts
const state = await lab("lab_straighten", {
  session, revision: history.revision, display,
  line: { frame: currentFrame, a: { x: 430, y: 1377 }, b: { x: 3780, y: 1326 } }
})
```

- `lab_straighten` traces the real edge near `line` in the displayed full frame and refits. Add the same real length at another place with `lab_edit` and `{type:"add_length", frame, a, b}`, also with `display`. Remove guides with `remove_guide` or `clear_view`. Each call is one revision. A guide that cannot be used returns a sentence for the student and changes nothing.
- Edges determine `k1` and `k2`. At least two lengths are needed for `tilt_x` and `tilt_y`.
- To flatten a reference pixel: q = (p − center_px) / radius_px, r² = |q|², u = q (1 + k1 r² + k2 r⁴), flat = center_px + radius_px × u / (1 + tilt_x u.x + tilt_y u.y). Past the picture's corners the radial part continues along its tangent.
- `origin_px`, the ruler, guides and marks stay in movie pixels. `pixels_per_meter` and `angle_rad` apply after flattening. `flattenPx`, `unflattenPx` and `worldToImagePx` in `frontend/src/lib/video/coords.ts` do this for overlays.
- `state.view_report` has one entry per guide. Edges give their bend in pixels and lengths a signed fraction from their average, each before and after.
- `set_calibration` and `calibrate` keep the current view. Setting the calibration to null removes it and its guides. Camera compensation refits it in the same revision.
- Measurement uncertainty excludes the uncertainty of this fit.

## Measurement noise and uncertainty

This is an optional, read-only view. Each returned track is independent, in request order, even without masses. Use the regular `series` query for system mechanics. Neither the raw series nor the saved document changes. Plot position from the original marks and velocity or acceleration from the selected view. Label fits, comparison overlays and interval results as using the original data if displayed alongside this view.

```ts
const options = { window: 11 }
const version = { session, revision: history.revision, tracks: [1, 2] }
const result = await lab("lab_query", {
  ...version, query: { type: "measurements", ...options }
})
// Only on a user export action
await lab("lab_export", { ...version, measurements: options })
```

Passing `measurements: {}` exports this view with defaults. Omitting the argument keeps the existing mechanics CSV. The typed response in [tracker.d.ts](tracker.d.ts) includes the resolved options, `length_unit` and one array of samples per track. Use the returned unit for the whole view. A calibrated experiment returns meters. Without a scale, the origin is the bottom-left pixel center, x right and y up. Display px, px/s and px/s² in that case.

| Option | Meaning |
| --- | --- |
| `window` | For acceleration only: maximum odd count of selected steps from 5 to 31, default 11. The fit uses actual experiment times, shifts away from suspected impacts and can shrink in pairs. |
| `position_sigma_px` | Positive standard deviation of each marked coordinate in full-resolution pixels. Omit for an estimate per track. A tracking match score is not a position uncertainty. |
| `scale_sigma_fraction` | Relative standard uncertainty in the length conversion, e.g. 0.01 for 1%. Defaults to 0. Requires calibration when positive. |
| `time_sigma_fraction` | Relative standard uncertainty of a common time scale. Defaults to 0. This excludes individual timestamp errors and incorrect speed ramps. |
| `break_before` | Increasing list of included frame IDs after the clip start. Each starts a new segment for both raw and filtered derivatives in this view. |

Both derivative paths leave gaps at missing marks and segment boundaries. Each sample has `position`, `raw_velocity`, `raw_acceleration`, `velocity`, `acceleration`, and matching `position_sigma`, `velocity_sigma`, `acceleration_sigma` coordinate pairs. Draw error bars only for non-null uncertainties. Derivative uncertainty refers to the fitted result. Blank fields in the CSV have the same meaning as null values in the response.

`status` and `window_used` describe the acceleration. `velocity_marks` is the number of marks behind the velocity. Whenever it is positive, show the velocity as an estimate, even at an `edge` or `poor_fit` row. Rows from older versions omit it, and `status` then covers both.

| Status | Display |
| --- | --- |
| `fit` | Show the estimated acceleration and the actual `window_used`. |
| `poor_fit` | Show the raw values and flag for review. The sample may be an impact candidate or lack a reliable fit. |
| `edge` | Fewer than two neighbors on either side. Keep only available raw values. |
| `unverified` | Insufficient information to estimate random noise. Keep raw values. A measured pixel uncertainty can enable filtering here. |
| `missing` | Leave the mark and all derivatives blank. |

### How the estimates work

The automatic estimate measures short-term jitter using four consecutive marks at a time. Normalized third divided differences cancel quadratic motion even with uneven frame times. For independent isotropic Gaussian noise the median 2D magnitude divided by √(2 ln 2) estimates the per-axis standard deviation. Fewer than eight valid groups or an estimate at the numerical floor returns null. These groups overlap and give a working noise estimate only.

Each track reports `impact_frames` in source frame numbers. These are candidate changes in velocity. Pushes, camera movement and tracking errors can also trigger them. Within an uninterrupted run, a 15-step detector compares quadratic motion against that same motion plus a velocity jump at the central time. The added term must explain at least six times the larger of the noise estimate and the remaining residual scale. Closely spaced events may merge. When the instantaneous model fits poorly, the larger raw acceleration within one step is retained. Missing observations and manual breaks stop the detector.

**Velocity.** Each axis is a quadratic whose acceleration may drift (an integrated Wiener process), seen through position errors that may repeat from step to step. A Kalman filter gives the likelihood of a drift rate and error correlation, with the unknown starting motion solved exactly. The estimate averages the plausible settings by likelihood, so its error bar includes that choice. If it clearly explains the marks better, the drift rate also varies along the clip, so a push does not make the coasting around it noisy. At each candidate in `impact_frames`, contacts of 1–15 steps compete with no contact at all. Velocity and acceleration may change freely during a contact, and similar lengths are blended. A mark more than eight noise scales from where its neighbors agree is ignored. Runs with fewer than five usable marks, or without a noise estimate, keep the method below. See `crates/engine/src/measurement/arc.rs`.

**Acceleration.** The filtered view preserves the raw reading at a candidate with no error bar. It fits the neighboring arcs separately, excluding the candidate from both. The slope is evaluated at the sample's own time even for a shifted window. If the residual standard deviation on either axis exceeds three times the input noise, it tries two fewer points, down to five. Auto mode uses the larger of the track jitter and each fit's residual standard deviation for derivative uncertainty. An explicit pixel uncertainty uses the supplied value directly. The error bars assume the selected boundaries are correct.

If jitter cannot be measured, a conservative screen uses the scale of rounding to a pixel (1/√12 px) to detect strong reversals. Only fits whose original window touches the event are attempted, with a half-pixel residual limit. All uncertainties stay null. Raw measurements, user marks, explicit breaks, and the standard analysis remain independent of automatic detection. The flagged sample is a finite-difference estimate over several frames. It cannot determine the instantaneous force in a collision.

For acceleration, or any order-k derivative d from these fits, combine the independent localization, scale and clock terms in quadrature. The localization term is the norm of the least-squares derivative weights times the position noise in length units. The common terms are d times the fractional scale uncertainty and k × d times the fractional time uncertainty. For a raw position k = 0 and the localization gain is one. These are marginal, first-order one-sigma estimates. Nearby estimates share marks and systematics. Do not combine them as independent observations. Bias, perspective, motion blur, camera shake, axis or origin errors and model selection can all invalidate the assumptions.

## Scientific details

Source frames use zero-based IDs in presentation order. The selected steps are start + k × stride up to end. With no capture override, time is the timestamp difference from the clip start plus `t0_s`. With an override, divide the source frame difference by `capture_fps` and add `t0_s`. Changing playback speed must never change physics.

### iPhone timing for the UI and simulation work

`Opened.iphone_timing` is optional. When present, `media.timestamps` already contains estimated physical times. The normal-speed ends, ramps and slow section have different step durations. Rust queries, CSV, the tracking predictor and the existing time display use this clock. Preserve the frame indices and avoid applying another slow-motion multiplier. `iphone_timing.presentation` contains the original video times used to seek and relink. Both timelines survive save and recovery.

- When the manual override is off, show “iPhone slow motion · estimated” with `estimated_capture_fps` and the inclusive `first_slow` to `last_slow` frame range. The mean frame rate over a ramp is a poor description of either section.
- When `clip.capture_fps` is set, show the manual rate as active. Clearing it restores the automatic times. The current interface can use the corrected times without a new command, but it does not label the estimate yet.
- For a simulated trajectory overlaid on an experiment, sample predictions at the Rust series' `t_s` values, including irregular steps and the time origin. Keep simulated positions separate from measured marks and tracking scores.

Fits use marked positions within the inclusive source frame selection. For u = t − reference_s, position is c0 + c1 u + c2 u². Acceleration for a quadratic fit is 2c2. Display the sample count and RMS residual. Interval queries compare trapezoidal velocity integration with measured displacement. They require velocities at both endpoints and every intermediate step. Average acceleration is Δv/Δt. With mass available, impulse is Δp and average net force is Δp/Δt. For collision work, choose endpoints whose three-frame velocity windows lie entirely before and after impact.

Polar angle is measured counterclockwise from the calibrated positive x axis about the calibrated origin. Unwrapping assumes less than half a turn between samples and restarts after a gap or a sample at the origin. For a group the angle describes the center of mass. Angular momentum sums the individual point masses' contributions. A group can have nonzero angular momentum and kinetic energy even with a stationary center of mass.
