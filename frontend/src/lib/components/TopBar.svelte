<script lang="ts">
  const web = import.meta.env.MODE === "chromebook";
  import { prefs, type ToolMode } from "../state/prefs.svelte";
  import { workspace } from "../state/store.svelte";
  import { theme } from "../state/theme.svelte";
  import { mode, type WorkspaceMode } from "../state/mode.svelte";
  import { simPrefs, type SimTool } from "../sim/simPrefs.svelte";
  import { compareDocFor, compareUi } from "../compare/workspace.svelte";
  import { getSimDoc } from "../sim/workspace.svelte";
  import { simUi } from "../sim/ui.svelte";
  import { toolbarFocus } from "../utils/toolbarFocus";
  import Icons, { type IconName } from "./Icons.svelte";

  interface Props {
    onOpenShortcuts: () => void;
  }

  let { onOpenShortcuts }: Props = $props();

  let openMenuVisible = $state(false);
  let saveMenuVisible = $state(false);

  // Ordered the way an experiment is done: set the scale, place axes, mark, then automate.
  const TOOLS: { id: ToolMode; label: string; icon: IconName; shortcut: string; tip: string }[] = [
    { id: "calibrate", label: "Calibrate", icon: "ruler", shortcut: "C", tip: "Set the real-world scale" },
    { id: "axes", label: "Axes", icon: "axes", shortcut: "A", tip: "Place the origin and rotate the axes" },
    { id: "mark", label: "Mark", icon: "crosshair", shortcut: "M", tip: "Click the object in each frame" },
    { id: "track", label: "Auto-track", icon: "track", shortcut: "T", tip: "Follow the object automatically" },
    { id: "pan", label: "Pan", icon: "hand", shortcut: "V", tip: "Move around the frame and inspect marks" },
  ];

  const WORKSPACES: { id: WorkspaceMode; label: string; tip: string }[] = [
    { id: "video", label: "Video", tip: "Video Analysis: track motion in footage (⌘1)" },
    { id: "simulation", label: "Simulation", tip: "Simulation: build and run physics models (⌘2)" },
    { id: "compare", label: "Compare", tip: "Compare: overlay a model on tracked footage (⌘3)" },
  ];

  const SIM_TOOLS: { id: SimTool; label: string; icon: IconName; shortcut: string; tip: string }[] = [
    { id: "move", label: "Move", icon: "pointer", shortcut: "M", tip: "Select objects and drag initial conditions" },
    { id: "pan", label: "Pan", icon: "hand", shortcut: "V", tip: "Move around the scene" },
    { id: "measure", label: "Measure", icon: "tape", shortcut: "D", tip: "Measure distances and angles" },
  ];

  let simFileMenuVisible = $state(false);
  const sim = $derived(mode.current === "simulation" ? getSimDoc() : null);
  const videoChrome = $derived(mode.current !== "simulation");

  const activeDoc = $derived(workspace.active);
  const cmp = $derived(mode.current === "compare" && activeDoc ? compareDocFor(activeDoc) : null);
  const calibrated = $derived(activeDoc?.snapshot.calibration != null);

  /**
   * The smoothing export writes the active object (or the selected objects) and works
   * without a scale, in pixels: it only needs marks.
   */
  const smoothingExportable = $derived(
    !!activeDoc &&
      activeDoc.measurementExportTrackIds.some(
        (id) => (activeDoc.snapshot.tracks.find((t) => t.id === id)?.marks.length ?? 0) > 0
      )
  );

  function closeMenus() {
    openMenuVisible = false;
    saveMenuVisible = false;
    simFileMenuVisible = false;
  }
</script>

<svelte:window
  onclick={(e) => {
    const target = e.target as HTMLElement | null;
    if (!target?.closest(".menu-anchor")) closeMenus();
  }}
  onkeydown={(e) => {
    if (e.key !== "Escape" || !(openMenuVisible || saveMenuVisible || simFileMenuVisible) || e.defaultPrevented) return;
    // A dialog or a popover holding focus gets this Escape first
    if (document.querySelector("dialog[open]") || document.activeElement?.closest(".popover")) return;
    e.preventDefault();
    closeMenus();
  }}
/>

<header class="topbar" class:crowded={videoChrome && workspace.sessions.length > 1}>
  <div class="bar-left">
    <div class="brand" title="Tracker Port">
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M2.5 15.5C5 5.5 9.5 2.6 15.5 9.8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" opacity="0.38" />
        <circle cx="2.9" cy="14.2" r="1.45" fill="currentColor" />
        <circle cx="5.6" cy="7.9" r="1.45" fill="currentColor" />
        <circle cx="9.6" cy="4.9" r="1.45" fill="currentColor" />
        <circle cx="13.6" cy="7" r="1.45" fill="currentColor" />
      </svg>
    </div>

    <div class="seg workspaces" role="tablist" aria-label="Workspace">
      {#each WORKSPACES as w (w.id)}
        <button type="button" role="tab" class="seg-item ws-item" aria-selected={mode.current === w.id} title={w.tip} onclick={() => mode.set(w.id)}>{w.label}</button>
      {/each}
    </div>

    {#if sim}
      <button
        type="button"
        class="btn-ghost icon-btn side-toggle"
        aria-pressed={simUi.libraryVisible || simUi.lab !== null}
        aria-label="Show library"
        title="Library and guided labs (⌥⌘L)"
        onclick={() => simUi.toggleLibrary()}
      >
        <Icons name="sidebar-left" size={15} />
      </button>
    {/if}

    {#if videoChrome && workspace.sessions.length > 0}
      <div class="tabs-strip" role="tablist" aria-label="Open experiments">
        {#each workspace.sessions as s (s.session)}
          {@const selected = s.session === workspace.activeSessionId}
          {@const dirty = s.snapshot.history.dirty}
          <div class="doc-tab" class:selected class:dirty role="presentation">
            <button
              type="button"
              role="tab"
              aria-selected={selected}
              class="doc-tab-trigger"
              onclick={() => workspace.selectSession(s.session)}
              title={dirty ? `${s.title} — edited` : s.title}
            >
              <span class="doc-tab-label">{s.title}</span>
            </button>
            <button
              type="button"
              class="doc-tab-close"
              aria-label={`Close ${s.title}`}
              title="Close (⌘W)"
              onclick={(e) => {
                e.stopPropagation();
                void workspace.closeSession(s.session);
              }}
            >
              <span class="dirty-dot" aria-hidden="true"></span>
              <span class="close-x"><Icons name="close" size={10} /></span>
            </button>
          </div>
        {/each}
      </div>
    {/if}

    {#if videoChrome}
    <div class="menu-anchor">
      <button
        type="button"
        class="btn-ghost add-btn"
        class:icon-btn={workspace.sessions.length > 0}
        aria-haspopup="menu"
        aria-expanded={openMenuVisible}
        aria-label="Open experiment or video"
        title="Open a video, project or example (⌘O)"
        onclick={() => {
          saveMenuVisible = false;
          openMenuVisible = !openMenuVisible;
        }}
      >
        <Icons name="plus" size={14} />
        {#if workspace.sessions.length === 0}
          <span>Open</span>
        {/if}
      </button>

      {#if openMenuVisible}
        <div class="menu menu-left" role="menu">
          <button
            type="button"
            role="menuitem"
            class="menu-item"
            onclick={() => {
              closeMenus();
              void workspace.open("video");
            }}
          >
            <Icons name="video" size={14} />
            <span>Open Video…</span>
            <kbd>{web ? "Ctrl+" : "⌘"}O</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            class="menu-item"
            onclick={() => {
              closeMenus();
              void workspace.open("project");
            }}
          >
            <Icons name="folder" size={14} />
            <span>Open Project…</span>
            <kbd>{web ? "Ctrl+Shift+" : "⇧⌘"}O</kbd>
          </button>
          <div class="menu-sep"></div>
          <button
            type="button"
            role="menuitem"
            class="menu-item"
            onclick={() => {
              closeMenus();
              void workspace.open("tutorial");
            }}
          >
            <Icons name="spark" size={14} />
            <span>Ball Toss Tutorial</span>
          </button>
          {#if web}
            <button type="button" role="menuitem" class="menu-item"
              onclick={() => { closeMenus(); void workspace.open("example"); }}>
              <Icons name="folder" size={14} />
              <span>Ball Toss Data</span>
            </button>
          {/if}
        </div>
      {/if}
    </div>
    {/if}
  </div>

  {#if sim}
    <div class="tool-bar" role="toolbar" aria-label="Tools" use:toolbarFocus>
      <div class="seg tools" role="group" aria-label="Canvas tool">
        {#each SIM_TOOLS as t (t.id)}
          <button type="button" class="seg-item tool" aria-pressed={simPrefs.tool === t.id} title={`${t.tip} (${t.shortcut})`} onclick={() => (simPrefs.tool = t.id)}>
            <Icons name={t.icon} size={14} />
            <span class="tool-label">{t.label}</span>
          </button>
        {/each}
      </div>
    </div>
  {:else if activeDoc && mode.current === "video"}
    <div class="tool-bar" role="toolbar" aria-label="Tools" use:toolbarFocus>
      <div class="seg tools" role="group" aria-label="Canvas tool">
        {#each TOOLS as t (t.id)}
          <button
            type="button"
            class="seg-item tool"
            aria-pressed={prefs.tool === t.id}
            title={`${t.tip} (${t.shortcut})`}
            data-tutorial-target={`tool-${t.id}`}
            onclick={() => (prefs.tool = t.id)}
          >
            <Icons name={t.icon} size={14} />
            <span class="tool-label">{t.label}</span>
            {#if t.id === "calibrate" && !calibrated}
              <span class="needs-attention" title="Not calibrated yet"></span>
              <span class="sr-only">(not calibrated)</span>
            {/if}
          </button>
        {/each}
      </div>
    </div>
  {:else}
    <div aria-hidden="true"></div>
  {/if}

  <div class="bar-right" role="toolbar" aria-label="Document actions" use:toolbarFocus>
    {#if sim}
      <div class="group" role="group" aria-label="History">
        <button type="button" class="btn-ghost icon-btn" aria-disabled={!sim.canUndo} aria-label={sim.undoLabel ? `Undo ${sim.undoLabel}` : "Undo"} title={sim.undoLabel ? `Undo ${sim.undoLabel} (⌘Z)` : "Undo (⌘Z)"} onclick={() => sim.canUndo && sim.undo()}>
          <Icons name="undo" size={15} />
        </button>
        <button type="button" class="btn-ghost icon-btn" aria-disabled={!sim.canRedo} aria-label={sim.redoLabel ? `Redo ${sim.redoLabel}` : "Redo"} title={sim.redoLabel ? `Redo ${sim.redoLabel} (⇧⌘Z)` : "Redo (⇧⌘Z)"} onclick={() => sim.canRedo && sim.redo()}>
          <Icons name="redo" size={15} />
        </button>
      </div>

      <span class="vsep" role="separator" aria-orientation="vertical"></span>

      <div class="group menu-anchor" role="group" aria-label="File">
        <button type="button" class="btn-ghost text-btn" title="Save simulation (⌘S)" onclick={() => void sim.save()}>
          <Icons name="save" size={14} />
          <span class="hide-narrow">Save</span>
        </button>
        <button
          type="button"
          class="btn-ghost text-btn"
          aria-haspopup="menu"
          aria-expanded={simFileMenuVisible}
          title="Open a simulation, or export data"
          onclick={() => {
            openMenuVisible = false;
            saveMenuVisible = false;
            simFileMenuVisible = !simFileMenuVisible;
          }}
        >
          <Icons name="export" size={14} />
          <span class="hide-narrow">File</span>
          <Icons name="chevron-down" size={10} />
        </button>
        {#if simFileMenuVisible}
          <div class="menu menu-right" role="menu">
            <button type="button" role="menuitem" class="menu-item" onclick={() => { closeMenus(); void sim.open(); }}>
              <Icons name="folder" size={14} />
              <span>Open Simulation…</span>
              <kbd>{web ? "Ctrl+" : "⌘"}O</kbd>
            </button>
            <button type="button" role="menuitem" class="menu-item" onclick={() => { closeMenus(); void sim.save(); }}>
              <Icons name="save" size={14} />
              <span>Save Simulation…</span>
              <kbd>⌘S</kbd>
            </button>
            <div class="menu-sep"></div>
            <button type="button" role="menuitem" class="menu-item" disabled={!sim.result} onclick={() => { closeMenus(); void sim.exportCsv(); }}>
              <Icons name="export" size={14} />
              <span>Export Data as CSV…</span>
            </button>
            <button type="button" role="menuitem" class="menu-item" disabled={!sim.result} onclick={() => { closeMenus(); void sim.copyCsv(); }}>
              <Icons name="copy" size={14} />
              <span>Copy Data as CSV</span>
            </button>
          </div>
        {/if}
      </div>

      <span class="vsep" role="separator" aria-orientation="vertical"></span>
    {:else if cmp}
      {@const m = cmp.model}
      <div class="group" role="group" aria-label="Model history">
        <button type="button" class="btn-ghost icon-btn" aria-disabled={!m.canUndo} aria-label={m.undoLabel ? `Undo ${m.undoLabel}` : "Undo"} title={m.undoLabel ? `Undo ${m.undoLabel} (⌘Z)` : "Undo model change (⌘Z)"} onclick={() => m.canUndo && m.undo()}>
          <Icons name="undo" size={15} />
        </button>
        <button type="button" class="btn-ghost icon-btn" aria-disabled={!m.canRedo} aria-label={m.redoLabel ? `Redo ${m.redoLabel}` : "Redo"} title={m.redoLabel ? `Redo ${m.redoLabel} (⇧⌘Z)` : "Redo model change (⇧⌘Z)"} onclick={() => m.canRedo && m.redo()}>
          <Icons name="redo" size={15} />
        </button>
      </div>

      <span class="vsep" role="separator" aria-orientation="vertical"></span>

      <div class="group" role="group" aria-label="Export">
        <button type="button" class="btn-ghost text-btn" disabled={!cmp.comparison} title="Export measured, model and residual columns as CSV (⌘E)" onclick={() => void cmp.exportCsv()}>
          <Icons name="export" size={14} />
          <span class="hide-narrow">Export</span>
        </button>
      </div>

      <span class="vsep" role="separator" aria-orientation="vertical"></span>
    {:else if activeDoc}
      <div class="group" role="group" aria-label="History" data-tutorial-target="history">
        <button
          type="button"
          class="btn-ghost icon-btn"
          aria-disabled={!activeDoc.snapshot.history.can_undo}
          aria-label="Undo"
          title="Undo (⌘Z)"
          onclick={() => {
            if (activeDoc.snapshot.history.can_undo) void activeDoc.undo();
          }}
        >
          <Icons name="undo" size={15} />
        </button>
        <button
          type="button"
          class="btn-ghost icon-btn"
          aria-disabled={!activeDoc.snapshot.history.can_redo}
          aria-label="Redo"
          title="Redo (⇧⌘Z)"
          onclick={() => {
            if (activeDoc.snapshot.history.can_redo) void activeDoc.redo();
          }}
        >
          <Icons name="redo" size={15} />
        </button>
      </div>

      <span class="vsep" role="separator" aria-orientation="vertical"></span>

      <div class="group menu-anchor" role="group" aria-label="Save and export" data-tutorial-target="save-export">
        <button
          type="button"
          class="btn-ghost text-btn"
          title="Save experiment (⌘S)"
          onclick={() => void activeDoc.save(false)}
        >
          <Icons name="save" size={14} />
          <span class="hide-narrow">Save</span>
        </button>

        <button
          type="button"
          class="btn-ghost text-btn"
          aria-haspopup="menu"
          aria-expanded={saveMenuVisible}
          title="Save as, or export measurements"
          onclick={() => {
            openMenuVisible = false;
            saveMenuVisible = !saveMenuVisible;
          }}
        >
          <Icons name="export" size={14} />
          <span class="hide-narrow">Export</span>
          <Icons name="chevron-down" size={10} />
        </button>

        {#if saveMenuVisible}
          <div class="menu menu-right" role="menu">
            <button
              type="button"
              role="menuitem"
              class="menu-item"
              onclick={() => {
                closeMenus();
                void activeDoc.save(true);
              }}
            >
              <Icons name="save" size={14} />
              <span>Save Project As…</span>
              <kbd>⇧⌘S</kbd>
            </button>
            <div class="menu-sep"></div>
            <button
              type="button"
              role="menuitem"
              class="menu-item"
              disabled={!activeDoc.snapshot.calibration}
              onclick={() => {
                closeMenus();
                void activeDoc.exportCsv();
              }}
            >
              <Icons name="export" size={14} />
              <span>Export CSV…</span>
            </button>
            <button
              type="button"
              role="menuitem"
              class="menu-item"
              disabled={!smoothingExportable}
              title="Raw and smoothed velocity and acceleration with ±1σ estimates, using the current smoothing settings"
              onclick={() => {
                closeMenus();
                void activeDoc.exportCsv(true);
              }}
            >
              <Icons name="export" size={14} />
              <span>Export with Smoothing &amp; Uncertainty…</span>
            </button>
            <button
              type="button"
              role="menuitem"
              class="menu-item"
              disabled={!activeDoc.snapshot.calibration}
              onclick={() => {
                closeMenus();
                void activeDoc.copyCsvToClipboard();
              }}
            >
              <Icons name="copy" size={14} />
              <span>Copy CSV</span>
            </button>
            {#if !activeDoc.snapshot.calibration}
              <p class="menu-note">
                Calibrate the scale to export measurements. Without a scale, the smoothing export is in
                pixels.
              </p>
            {/if}
          </div>
        {/if}
      </div>

      <span class="vsep" role="separator" aria-orientation="vertical"></span>
    {/if}

    <div class="group" role="group" aria-label="Appearance and help">
      {#if sim}
        <button type="button" class="btn-ghost icon-btn" aria-pressed={simPrefs.inspectorOpen} aria-label="Show inspector" title="Inspector (⌥⌘I)" onclick={() => (simPrefs.inspectorOpen = !simPrefs.inspectorOpen)}>
          <Icons name="sidebar-right" size={15} />
        </button>
      {:else if cmp}
        <button type="button" class="btn-ghost icon-btn" aria-pressed={compareUi.inspectorVisible} aria-label="Show inspector" title="Inspector (⌥⌘I)" onclick={() => compareUi.toggleInspector()}>
          <Icons name="sidebar-right" size={15} />
        </button>
      {/if}
      {#if activeDoc?.isTutorial && mode.current === "video"}
        <button
          type="button"
          class="btn-ghost text-btn tutorial-toggle"
          aria-pressed={activeDoc.tutorialOpen}
          title={activeDoc.tutorialOpen ? "Hide tutorial guide" : "Show tutorial guide"}
          onclick={() => (activeDoc.tutorialOpen = !activeDoc.tutorialOpen)}
        >
          <Icons name="book" size={14} />
          <span class="hide-narrow">Guide</span>
        </button>
      {/if}
      {#if web}
        <a class="btn-ghost icon-btn" href="?benchmark" target="_blank" rel="noopener"
          aria-label="Performance settings and device benchmark" title="Performance settings and device benchmark">
          <Icons name="sliders" size={15} />
        </a>
      {/if}
      <button
        type="button"
        class="btn-ghost icon-btn"
        aria-label={theme.resolvedDark ? "Switch to light appearance" : "Switch to dark appearance"}
        title={theme.resolvedDark ? "Light appearance" : "Dark appearance"}
        onclick={() => theme.toggle()}
      >
        <Icons name={theme.resolvedDark ? "sun" : "moon"} size={15} />
      </button>
      <button
        type="button"
        class="btn-ghost icon-btn"
        aria-label="Keyboard shortcuts"
        title="Keyboard shortcuts (?)"
        onclick={onOpenShortcuts}
      >
        <Icons name="keyboard" size={15} />
      </button>
    </div>
  </div>
</header>

<style>
  .topbar {
    height: 44px;
    flex-shrink: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: 12px;
    padding: 0 8px 0 12px;
    background: var(--bg-chrome);
    border-bottom: 1px solid var(--border);
  }

  .bar-left {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .brand {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--text-primary);
    flex-shrink: 0;
    padding-right: 4px;
  }

  /* Workspace switcher */
  .workspaces {
    padding: 2px;
    border-radius: 8px;
    margin-right: 6px;
  }

  .ws-item {
    height: 24px;
    padding: 0 10px;
    font-size: var(--text-sm);
    border-radius: 6px;
  }

  .side-toggle {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
  }

  /* Document tabs */
  .tabs-strip {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .tabs-strip::-webkit-scrollbar {
    display: none;
  }

  .doc-tab {
    position: relative;
    display: inline-flex;
    align-items: center;
    flex: 0 1 168px;
    min-width: 76px;
    height: 28px;
    border-radius: var(--radius-md);
    color: var(--text-secondary);
  }

  @media (hover: hover) {
    .doc-tab:hover:not(.selected) {
      background: var(--bg-hover);
    }
  }

  .doc-tab.selected {
    background: var(--bg-active);
    color: var(--text-primary);
  }

  .doc-tab-trigger {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0 4px 0 10px;
    justify-content: flex-start;
    font-size: var(--text-sm);
    font-weight: 500;
    color: inherit;
    border: none;
  }

  .doc-tab-label {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .doc-tab-close {
    position: relative;
    width: 18px;
    height: 18px;
    margin-right: 5px;
    flex-shrink: 0;
    border-radius: var(--radius-xs);
    color: var(--text-muted);
    border: none;
  }

  .close-x {
    display: inline-flex;
    opacity: 0;
  }

  .dirty-dot {
    position: absolute;
    inset: 0;
    margin: auto;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--text-secondary);
    display: none;
  }

  .doc-tab.dirty .dirty-dot {
    display: block;
  }

  .doc-tab:hover .close-x,
  .doc-tab.selected:not(.dirty) .close-x,
  .doc-tab-close:focus-visible .close-x {
    opacity: 1;
  }

  .doc-tab:hover .dirty-dot,
  .doc-tab-close:focus-visible .dirty-dot {
    display: none;
  }

  @media (hover: hover) {
    .doc-tab-close:hover {
      background: var(--bg-active);
      color: var(--text-primary);
    }
  }

  .add-btn {
    height: 28px;
    flex-shrink: 0;
    gap: 6px;
  }

  .add-btn.icon-btn {
    width: 28px;
  }

  /* Tools */
  .tool-bar {
    display: flex;
    justify-content: center;
  }

  .seg.tools {
    padding: 2px;
    border-radius: 8px;
  }

  .tool {
    position: relative;
    height: 26px;
    padding: 0 11px 0 9px;
    gap: 6px;
    font-size: var(--text-sm);
    border-radius: 6px;
  }

  .tool[aria-pressed="true"] :global(svg) {
    color: var(--text-primary);
  }

  .needs-attention {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--status-warn);
    margin-left: -1px;
  }

  /* Right cluster */
  .bar-right {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    min-width: 0;
  }

  .group {
    display: inline-flex;
    align-items: center;
    gap: 1px;
  }

  .bar-right .icon-btn {
    width: 28px;
    height: 28px;
  }

  .text-btn {
    height: 28px;
    padding: 0 8px;
    gap: 6px;
  }

  .menu-anchor {
    position: relative;
  }

  .menu-left {
    top: calc(100% + 6px);
    left: 0;
  }

  .menu-right {
    top: calc(100% + 6px);
    right: 0;
  }

  .menu-note {
    margin: 2px 8px 4px;
    font-size: var(--text-xs);
    color: var(--text-muted);
    /* About the width of the longest export item, so the note does not widen the menu */
    max-width: 236px;
    text-wrap: pretty;
  }

  @media (max-width: 1180px) {
    .hide-narrow {
      display: none;
    }
  }

  @media (max-width: 1100px) {
    .ws-item {
      padding: 0 7px;
      font-size: var(--text-xs);
    }
  }

  @media (max-width: 1020px) {
    .tool-label {
      display: none;
    }
    .tool {
      padding: 0 8px;
    }
  }

  /* Several experiments open: tool labels give way to the document tabs */
  @media (max-width: 1360px) {
    .topbar.crowded .tool-label {
      display: none;
    }
    .topbar.crowded .tool {
      padding: 0 8px;
    }
  }
</style>
