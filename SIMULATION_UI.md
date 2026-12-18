# Simulation and Compare: frontend architecture

Last updated: 2026-12-16. This document covers the Svelte 5 frontend for the Simulation and Compare workspaces. The physics engine contract is in [SIMULATION_API.md](SIMULATION_API.md), the engine's status is in [SIMULATION_STATUS.md](SIMULATION_STATUS.md), and open engine requests are in [BACKEND_REQUESTS.md](BACKEND_REQUESTS.md#simulation-engine-requests-frontend--gemini--december-16).

## Ground rules

- **Rust computes, the frontend draws.** Every position, velocity, energy, momentum, residual and fit statistic shown comes from a `sim_*` command. The frontend only:
  - blends drawn positions between two returned samples so animation stays smooth at any playback speed. Readouts always show an exact returned sample (`sim/timeline.ts`).
  - converts units for display (rad to °).
  - lays out arrows, axes and labels.
- **One host adapter.** `sim/host.ts` picks the host:
  - Tauri IPC in the Mac app.
  - The browser worker runs a WebAssembly build of the same Rust crate through `crates/browser`. Vite serves it at `/__sim-preview.wasm` during local development. The Chromebook build ships `engine.wasm` alongside its static files.
  - A fixture host in unit tests.

  No mock physics exists anywhere in the app.
- **Latest wins.** Each document has its own channel (`SimChannel`). `Coalescer` keeps at most one request in flight and drops stale results, so dragging a slider or a vector handle recomputes as fast as Rust answers. It never queues a backlog.
- **Video Analysis is unchanged.** Compare reads the existing `LabSession` (calibration, marks, physical timestamps, playhead) and adds one optional hook to `StageRenderer` (`overlay`). Nothing else in the video path changed.

## Workspaces

The top bar's segmented switcher selects a workspace (⌘1, ⌘2, ⌘3). Shortcuts in `App.svelte` are scoped to the active workspace, and the shortcuts sheet (`?`) lists the set for that workspace.

| Workspace | Entry component | State |
| --- | --- | --- |
| Video Analysis | existing components | `state/store.svelte.ts` (`LabSession`) |
| Simulation | `components/sim/SimulationWorkspace.svelte` | `sim/simDoc.svelte.ts` (`SimDocument`), `sim/simPrefs.svelte.ts`, `sim/ui.svelte.ts` |
| Compare | `components/compare/CompareWorkspace.svelte` | `compare/compareDoc.svelte.ts` (`CompareDoc`), `compare/workspace.svelte.ts` |

### Simulation layout

```
┌ Library / Guided labs ┬──────────── Stage (canvas) ────────────┬ Inspector ┐
│ model thumbnails      │ bodies, trails, ghosts, v / a / F       │ objects   │
│ (drawn from catalog   │ arrows, FBD inset, measure tool,        │ initial   │
│  defaults)            │ draggable position and velocity handles │ vectors   │
│                       ├──────────── Transport ──────────────────┤ params    │
│                       │ ⏮ ◀ ▶ ▶| speed · t · scrubber · events │ solver    │
│                       ├──── Graph ──┬──── Graph ──┬─ Readouts ──┤           │
│                       │ synced      │ synced      │ values ·    │           │
│                       │ cursor      │ cursor      │ energy ·    │           │
│                       │             │             │ equations   │           │
└───────────────────────┴─────────────┴─────────────┴─────────────┴───────────┘
```

- **Library** (`SimLibrary`): docked in wide windows. Below 1000 px it becomes a drawer (⌥⌘L). **Guided labs** (`LabGuide`, `sim/labs.ts`) use the same column. Each lab walks through question, prediction, experiment, equations, graph and explanation, then compares the student's prediction with the engine's result.
- **Stage** (`SimStage`, `sim/scene/*`): a Retina canvas with a world-to-screen `View`. It supports pan, wheel zoom, fit, a grid (off, major or fine) whose spacing follows the zoom, axes and a two-point measuring tool. Snapping is on by default; Shift inverts it. Handles edit initial position and velocity, and each drag is one undoable gesture.
- **Inspector** (`SimInspector`): collapsible sections. `NumberField` pairs a slider with a precise numeric field and its unit. `VectorField` edits vectors as x and y components or as magnitude and angle.
- **Graphs** (`SimGraphs`, `sim/plot/*`): two plots with a quantity picker. The cursor stays in sync with the stage and the transport. Click or drag on a plot to seek.
- **Readouts** (`SimReadouts`, `EquationList`): exact sample values, energy and momentum bars, and the model's equations with the current values substituted.

### Compare layout

```
┌──────── Video (CompareStage) ────────┬── Graphs (CompareGraphs) ──┬ Inspector ─────┐
│ footage + measured marks (track      │ Overlaid | Side by side    │ Measured data  │
│ color) + model path (dashed ink) +   │ measured dots · model line │  object, frames│
│ predicted rings + residual links +   │ residual strip             │ Model          │
│ Δr at the playhead                   ├── Fit statistics ──────────┤  type, refit   │
├──────── Shared video timeline ───────┤ RMS · bias · max · R² · χ²ν│ Parameters     │
└──────────────────────────────────────┴────────────────────────────┴────────────────┘
```

- **Measured and predicted values look different everywhere.**
  - Measured values are filled dots in the track's color.
  - The model is a dashed ink line, with hollow rings at each compared frame.
  - Residuals (measured − model) are thin links on the video and a strip under each graph.
  - The legend chips toggle each layer.
- **Time is physical time.** Rust evaluates the model at the video's corrected timestamps, including iPhone slow-motion ramps. Scrubbing a graph seeks the video to the nearest compared frame, and the video playhead drives every cursor.
- **The model is an ordinary `SimDocument`** whose runner calls `sim_compare_experiment` instead of `sim_run`. Parameter edits, drags, undo and redo, and the inspector therefore behave exactly as in Simulation, and every edit re-runs the comparison. **Fit to data** calls `sim_derive_initial_conditions`. When marks, the clip or the calibration change in Video Analysis, the comparison re-runs automatically, retrying a `stale_revision` up to three times.
- **Responsive.** Below 1000 px the inspector becomes a drawer (⌥⌘I), so the video and graphs keep the width. Below 640 px, which happens only in the browser preview, video and graphs stack. The legend chips collapse to icons, and the stats table drops the word labels but keeps the symbols and every number.

## Model views (adding a model)

Each model type has one `ModelView` (`sim/models/types.ts`), registered in `sim/models/index.ts`. A view describes how to present a model; it never describes how the model moves:

| Member | Purpose |
| --- | --- |
| `defaultConfig`, `normalize` | Starting configuration; keeps dependent fields consistent after an edit |
| `bodies`, `bodyList` | Objects in the inspector; adding and removing bodies (collisions, N-body) |
| `sections`, `vectors` | Inspector parameters (path, unit, range, symbol) and editable vectors |
| `extent`, `drawEnvironment`, `drawConnectors`, `drawBody`, `drawAnnotations` | Scene drawing in world units: ramps, springs, strings, wheels, fields, circuits |
| `handles` | Draggable stage handles, each mapped to configuration paths |
| `graphs`, `readouts`, `equations` | Default graphs, readout rows, live equations |

To add a model, for example a future magnetism or circuit model:

1. Gemini adds it to the engine and the catalog.
2. Write a view file in `sim/models/`.
3. Register the view.
4. Optionally add a library thumbnail in `sim/previews.ts`.

The workspace, inspector, graphs, transport, history, save and restore, and Compare need no changes. Models without a view fall back to a generic view built from the catalog's parameter schema (`catalogParams.ts`).

## Files

```
frontend/src/lib/
  sim/
    host.ts            host adapter (desktop, dev preview, tests), latest-wins channel, Coalescer, error wording
    types.ts           re-exports api/simulation.d.ts
    simDoc.svelte.ts   SimDocument: config, result, playback, gestures, undo/redo, autosave, save/open/export
    history.ts         undo/redo stacks
    paths.ts           immutable nested config edits
    timeline.ts        sample lookup and display blending
    quantities.ts      plottable quantities and symbols
    forces.ts          free-body diagram forces (engine-reported only)
    labs.ts            guided mini-labs
    previews.ts        library thumbnails
    simPrefs.svelte.ts persisted display preferences
    ui.svelte.ts       transient UI state (drawer, active lab)
    workspace.svelte.ts the Simulation document and catalog loading
    models/            one ModelView per model type
    scene/             view transform, theme, drawing primitives, stage renderer
    plot/              publication-style plot renderer and series building
  compare/
    compareDoc.svelte.ts  CompareDoc: derive, compare, range, body, uncertainty, export
    quantities.ts         comparable quantities and stats rows
    series.ts             measured, model and residual plot series
    overlay.ts            video overlay drawing
    workspace.svelte.ts   one CompareDoc per open experiment; display preferences
  components/sim/      Simulation UI
  components/compare/  Compare UI
  dev/remote.ts        development-only remote control for testing the Mac app (see below)
```

## Testing

- `npm test`: unit tests. `src/lib/sim/__tests__` and `src/lib/compare/__tests__` run the frontend against the real engine outputs in `api/fixtures/simulation/` through a test host. They cover history, paths, timeline blending, the Coalescer, error wording, the `SimDocument` gesture and undo model, comparison series, `CompareDoc` (derive, then compare, plus blockers, ranges, uncertainty, the stale-revision retry and export).
- `npm run check`: svelte-check and TypeScript, strict.
- **Browser preview** (`npm run dev`, then `npm run sim:preview-wasm` once): Simulation runs the real Rust engine compiled to WebAssembly. For Video Analysis and Compare in the browser, use `npm run build:web` and `npm run preview:web` in `frontend/`.
- **Driving the Mac app during development:** `npm run dev:remote -- <command> [json]` sends a fixed set of UI actions to the running app over Vite's HMR socket:
  - `state`, `mode`, `open-example`, `seek`
  - `click`, `select`, `type`, `key`
  - `zoom`, which emulates smaller windows
  - `compare-pref`, `theme`

  This lets you test the real IPC path while the window stays in the background. It exists only under `vite serve` and requires a per-run token in `node_modules/.cache/tp-dev-token`. It is never part of a build.
