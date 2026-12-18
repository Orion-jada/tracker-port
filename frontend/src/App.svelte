<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { getAdapter } from "./lib/adapter";
  import { beginDrag, type DragSession } from "./lib/utils/dragGuard";
  import AnalysisPanel from "./lib/components/AnalysisPanel.svelte";
  import ConfirmDialog from "./lib/components/ConfirmDialog.svelte";
  import ShortcutsDialog from "./lib/components/ShortcutsDialog.svelte";
  import TimelineBar from "./lib/components/TimelineBar.svelte";
  import ToastRegion from "./lib/components/ToastRegion.svelte";
  import TopBar from "./lib/components/TopBar.svelte";
  import TutorialGuide from "./lib/components/TutorialGuide.svelte";
  import VideoStage from "./lib/components/VideoStage.svelte";
  import WelcomeView from "./lib/components/WelcomeView.svelte";
  import { prefs } from "./lib/state/prefs.svelte";
  import { mode, type WorkspaceMode } from "./lib/state/mode.svelte";
  import SimulationWorkspace from "./lib/components/sim/SimulationWorkspace.svelte";
  import CompareWorkspace from "./lib/components/compare/CompareWorkspace.svelte";
  import { simPrefs } from "./lib/sim/simPrefs.svelte";
  import { getSimDoc } from "./lib/sim/workspace.svelte";
  import { simUi } from "./lib/sim/ui.svelte";
  import { workspace } from "./lib/state/store.svelte";
  import { compareDocFor, compareUi } from "./lib/compare/workspace.svelte";
  import { graphInspector } from "./lib/plots/inspectorState.svelte";

  let shortcutsOpen = $state(false);
  let splitEl = $state<HTMLDivElement | null>(null);
  let draggingSplit = $state(false);
  let splitDragSession: DragSession | null = null;
  let leftPaneEl = $state<HTMLDivElement | null>(null);
  let timelineSlotEl = $state<HTMLDivElement | null>(null);

  const activeDoc = $derived(workspace.active);

  /*
   * Toasts sit over the bottom of the stage pane, just above the timeline, so they
   * never cover the transport or the analysis headers. The pane geometry is measured
   * (min-widths and the stacked narrow layout make the ratio alone inaccurate) and
   * handed to ToastRegion as CSS custom properties on the shell.
   */
  let stageLeftPx = $state(0);
  let stageWidthPx = $state<number | null>(null);
  let stageBottomInsetPx = $state<number | null>(null);

  $effect(() => {
    const pane = leftPaneEl;
    const slot = timelineSlotEl;
    if (!pane || !slot) {
      stageWidthPx = null;
      stageBottomInsetPx = null;
      return;
    }
    const measure = () => {
      const paneRect = pane.getBoundingClientRect();
      const slotRect = slot.getBoundingClientRect();
      stageLeftPx = Math.round(paneRect.left);
      stageWidthPx = Math.round(paneRect.width);
      stageBottomInsetPx = Math.max(0, Math.round(window.innerHeight - slotRect.top));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(pane);
    ro.observe(slot);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  });

  const shellStyle = $derived.by(() => {
    if (!activeDoc || mode.current !== "video") return undefined;
    const stageW =
      stageWidthPx !== null ? `${stageWidthPx}px` : `${(prefs.leftPaneRatio * 100).toFixed(2)}%`;
    const inset = stageBottomInsetPx !== null ? `${stageBottomInsetPx}px` : "78px";
    return `--stage-x: ${stageLeftPx}px; --stage-w: ${stageW}; --stage-bottom-inset: ${inset};`;
  });

  onMount(() => {
    let unlisten: (() => void) | null = null;
    void getAdapter()
      .window.onCloseRequested(() => workspace.handleWindowClose())
      .then((fn) => {
        unlisten = fn;
      });
    void workspace.loadRecoveries();

    return () => {
      unlisten?.();
    };
  });

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return (
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable
    );
  }

  function handleGlobalKeydown(e: KeyboardEvent) {
    // A focused widget already handled this key (the timeline scrubber steps
    // frames on arrows/Home/End, a toolbar moves focus between its buttons,
    // popovers consume Escape). Acting again here would double-step.
    if (e.defaultPrevented || graphInspector.isOpen) return;

    const mod = e.metaKey || e.ctrlKey;

    // Escape stops a running tracking pass (no points are added). An open dialog,
    // popover or menu takes Escape first: their handlers run after this one.
    if (
      e.key === "Escape" &&
      !mod &&
      mode.current !== "simulation" &&
      activeDoc?.trackingActive &&
      !document.querySelector("dialog[open], .popover, .menu")
    ) {
      e.preventDefault();
      activeDoc.cancelAutoTrack();
      return;
    }

    // Workspace switching: ⌘1 Video Analysis, ⌘2 Simulation, ⌘3 Compare
    if (mod && !e.shiftKey && !e.altKey && (e.key === "1" || e.key === "2" || e.key === "3")) {
      e.preventDefault();
      const modes: WorkspaceMode[] = ["video", "simulation", "compare"];
      mode.set(modes[Number(e.key) - 1]!);
      return;
    }

    if (mode.current === "simulation") {
      handleSimKeydown(e, mod);
      return;
    }

    // Compare edits the model, not the marks: undo/redo and ⌥⌘I act on the comparison
    if (mode.current === "compare" && activeDoc) {
      const cmp = compareDocFor(activeDoc);
      if (mod && e.key.toLowerCase() === "z" && !isEditableTarget(e.target)) {
        e.preventDefault();
        if (e.shiftKey) cmp.model.redo();
        else cmp.model.undo();
        return;
      }
      if (mod && e.altKey && e.code === "KeyI") {
        e.preventDefault();
        compareUi.toggleInspector();
        return;
      }
      if (mod && e.key.toLowerCase() === "e" && !e.shiftKey) {
        e.preventDefault();
        void cmp.exportCsv();
        return;
      }
      // The Compare stage is inspect-only: no marking tools, no erasing
      if (!mod && !e.altKey && /^[mcatvlMCATVL]$|^Backspace$|^Delete$/.test(e.key)) return;
    }

    if (mod && e.key.toLowerCase() === "o") {
      e.preventDefault();
      void workspace.open(e.shiftKey ? "project" : "video");
      return;
    }

    if (mod && e.key.toLowerCase() === "s" && activeDoc) {
      e.preventDefault();
      void activeDoc.save(e.shiftKey);
      return;
    }

    if (mod && e.key.toLowerCase() === "z" && activeDoc && !isEditableTarget(e.target)) {
      e.preventDefault();
      if (e.shiftKey) void activeDoc.redo();
      else void activeDoc.undo();
      return;
    }

    if (mod && e.key.toLowerCase() === "w" && activeDoc) {
      e.preventDefault();
      void workspace.closeSession(activeDoc.session);
      return;
    }

    if (isEditableTarget(e.target) || workspace.closePrompt || shortcutsOpen) return;

    if (e.key === "?") {
      e.preventDefault();
      shortcutsOpen = true;
      return;
    }

    if (!activeDoc) return;

    switch (e.key) {
      case " ":
        e.preventDefault();
        activeDoc.togglePlay();
        break;
      case "ArrowLeft":
      case ",":
        e.preventDefault();
        activeDoc.stepByStride(-1);
        break;
      case "ArrowRight":
      case ".":
        e.preventDefault();
        activeDoc.stepByStride(1);
        break;
      case "Home":
        e.preventDefault();
        activeDoc.jumpToClipEdge("start");
        break;
      case "End":
        e.preventDefault();
        activeDoc.jumpToClipEdge("end");
        break;
      case "m":
      case "M":
        prefs.tool = "mark";
        break;
      case "c":
      case "C":
        prefs.tool = "calibrate";
        break;
      case "a":
      case "A":
        prefs.tool = "axes";
        break;
      case "t":
      case "T":
        if (import.meta.env.MODE !== "chromebook") prefs.tool = "track";
        break;
      case "v":
      case "V":
        prefs.tool = "pan";
        break;
      case "l":
      case "L":
        prefs.showLoupe = !prefs.showLoupe;
        break;
      case "Backspace":
      case "Delete": {
        const hasMark = activeDoc.activeTrack?.marks.some(
          (m) => m.frame === activeDoc.currentFrame
        );
        if (hasMark) {
          e.preventDefault();
          void activeDoc.eraseMark(activeDoc.currentFrame);
        }
        break;
      }
    }
  }

  function handleSimKeydown(e: KeyboardEvent, mod: boolean) {
    const sim = getSimDoc();
    if (mod && e.key.toLowerCase() === "o") {
      e.preventDefault();
      void sim.open();
      return;
    }
    if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void sim.save();
      return;
    }
    if (mod && e.key.toLowerCase() === "z" && !isEditableTarget(e.target)) {
      e.preventDefault();
      if (e.shiftKey) sim.redo();
      else sim.undo();
      return;
    }
    if (mod && e.altKey && e.code === "KeyL") {
      e.preventDefault();
      simUi.toggleLibrary();
      return;
    }
    if (mod && e.altKey && e.code === "KeyI") {
      e.preventDefault();
      simPrefs.inspectorOpen = !simPrefs.inspectorOpen;
      return;
    }
    if (mod || e.altKey) return;
    if (isEditableTarget(e.target) || workspace.closePrompt || shortcutsOpen) return;
    // Sliders and the scrubber handle their own arrow keys
    if (e.target instanceof HTMLElement && (e.target.getAttribute("role") === "slider" || (e.target as HTMLInputElement).type === "range")) {
      if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") return;
    }
    switch (e.key) {
      case "?":
        e.preventDefault();
        shortcutsOpen = true;
        break;
      case " ":
        e.preventDefault();
        sim.togglePlay();
        break;
      case "ArrowLeft":
      case ",":
        e.preventDefault();
        sim.step(-1);
        break;
      case "ArrowRight":
      case ".":
        e.preventDefault();
        sim.step(1);
        break;
      case "Home":
        e.preventDefault();
        sim.reset();
        break;
      case "End":
        e.preventDefault();
        sim.jumpToEnd();
        break;
      case "r":
      case "R":
        e.preventDefault();
        sim.reset();
        break;
      case "m":
      case "M":
        simPrefs.tool = "move";
        break;
      case "v":
      case "V":
        simPrefs.tool = "pan";
        break;
      case "d":
      case "D":
        simPrefs.tool = "measure";
        break;
    }
  }

  function startSplitDrag(e: PointerEvent) {
    if (e.button !== 0 || !splitEl) return;
    splitDragSession?.end();
    draggingSplit = true;
    splitDragSession = beginDrag({
      event: e,
      element: e.currentTarget as HTMLElement,
      cursor: "col-resize",
      onCancel: () => {
        draggingSplit = false;
        splitDragSession = null;
      },
    });
  }

  function onSplitMove(e: PointerEvent) {
    if (!draggingSplit || !splitEl) return;
    const rect = splitEl.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / Math.max(1, rect.width);
    prefs.leftPaneRatio = Math.max(0.36, Math.min(0.72, ratio));
  }

  function endSplitDrag() {
    if (!draggingSplit && !splitDragSession) return;
    draggingSplit = false;
    splitDragSession?.end();
    splitDragSession = null;
  }

  onDestroy(() => {
    splitDragSession?.end();
    splitDragSession = null;
  });
</script>

<svelte:window onkeydown={handleGlobalKeydown} />

<div class="app-shell" style={shellStyle}>
  <TopBar onOpenShortcuts={() => (shortcutsOpen = true)} />

  {#if mode.current === "simulation"}
    <SimulationWorkspace />
  {:else if mode.current === "compare"}
    <CompareWorkspace />
  {:else if activeDoc}
    <div class="workspace-body">
      {#if activeDoc.isTutorial && activeDoc.tutorialOpen}
        <TutorialGuide doc={activeDoc} />
      {/if}

      <div class="studio-split" bind:this={splitEl}>
        <div
          class="left-workspace"
          bind:this={leftPaneEl}
          style="flex-basis: {(prefs.leftPaneRatio * 100).toFixed(2)}%;"
        >
          <VideoStage doc={activeDoc} />
          <div class="timeline-slot" bind:this={timelineSlotEl}>
            <TimelineBar doc={activeDoc} />
          </div>
        </div>

        <div
          class="v-splitter"
          class:active={draggingSplit}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize video stage and analysis studio"
          onpointerdown={startSplitDrag}
          onpointermove={onSplitMove}
          onpointerup={endSplitDrag}
          onpointercancel={endSplitDrag}
        ></div>

        <div class="right-workspace">
          <AnalysisPanel doc={activeDoc} />
        </div>
      </div>
    </div>
  {:else}
    <WelcomeView />
  {/if}

  <ConfirmDialog />
  <ShortcutsDialog open={shortcutsOpen} workspace={mode.current} onClose={() => (shortcutsOpen = false)} />
  <ToastRegion />
</div>

<style>
  .app-shell {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--bg-chrome);
  }

  .workspace-body {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: row;
    overflow: hidden;
  }

  .studio-split {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: row;
    overflow: hidden;
  }

  .left-workspace {
    display: flex;
    flex-direction: column;
    min-width: 340px;
    min-height: 0;
    flex-shrink: 0;
    flex-grow: 0;
    overflow: hidden;
  }

  .timeline-slot {
    flex-shrink: 0;
    min-width: 0;
  }

  .right-workspace {
    flex: 1;
    min-width: 310px;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  /* Hairline splitter with an invisible 7px grab area */
  .v-splitter {
    position: relative;
    z-index: 20;
    width: 1px;
    flex-shrink: 0;
    background: var(--border);
    cursor: col-resize;
    touch-action: none;
  }

  .v-splitter::before {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: -3px;
    right: -3px;
  }

  .v-splitter::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: -0.5px;
    width: 2px;
    background: transparent;
    pointer-events: none;
  }

  @media (hover: hover) {
    .v-splitter:hover::after {
      background: color-mix(in srgb, var(--accent) 35%, transparent);
    }
  }

  .v-splitter.active::after {
    background: color-mix(in srgb, var(--accent) 35%, transparent);
  }

  @media (prefers-reduced-motion: no-preference) {
    .v-splitter::after {
      transition: background-color 120ms ease 80ms;
    }
    .v-splitter.active::after {
      transition-delay: 0ms;
    }
  }

  @media (max-width: 820px) {
    .studio-split {
      flex-direction: column;
    }
    .left-workspace {
      flex-basis: 52% !important;
      min-width: 0;
    }
    .right-workspace {
      min-width: 0;
    }
    .v-splitter {
      display: none;
    }
  }
</style>
