<script lang="ts">
  import Icons from "./Icons.svelte";
  import type { WorkspaceMode } from "../state/mode.svelte";

  interface Props {
    open: boolean;
    onClose: () => void;
    /** Which workspace's shortcuts to list; each keeps the same keys for the same ideas. */
    workspace?: WorkspaceMode;
  }

  let { open, onClose, workspace = "video" }: Props = $props();

  let dialogEl: HTMLDialogElement | null = null;
  let pressedOutside = false;

  $effect(() => {
    if (!dialogEl) return;
    if (open && !dialogEl.open) {
      dialogEl.showModal();
    } else if (!open && dialogEl.open) {
      dialogEl.close();
    }
  });

  function isOutside(e: PointerEvent): boolean {
    if (!dialogEl) return false;
    const r = dialogEl.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  }

  /**
   * A shortcut is a list of alternatives. Each alternative is a sequence of key caps
   * (one cap per physical key), optionally followed by a muted word such as "drag".
   * `joiner` is the muted word between alternatives: "/" when they map to the paired
   * actions named in the label, "or" when they are synonyms.
   */
  interface Combo {
    keys: string[];
    suffix?: string;
    prefix?: string;
  }
  interface Shortcut {
    label: string;
    combos: Combo[];
    joiner?: "/" | "or";
  }
  interface Group {
    name: string;
    items: Shortcut[];
  }

  const WORKSPACES: Group = {
    name: "Workspaces",
    items: [
      { label: "Video analysis", combos: [{ keys: ["⌘", "1"] }] },
      { label: "Simulation", combos: [{ keys: ["⌘", "2"] }] },
      { label: "Compare", combos: [{ keys: ["⌘", "3"] }] },
    ],
  };

  const SIMULATION: Group[][] = [
    [
      {
        name: "Playback",
        items: [
          { label: "Play or pause", combos: [{ keys: ["Space"] }] },
          { label: "Step back", combos: [{ keys: ["←"] }, { keys: [","] }], joiner: "or" },
          { label: "Step forward", combos: [{ keys: ["→"] }, { keys: ["."] }], joiner: "or" },
          { label: "Start / end", combos: [{ keys: ["Home"] }, { keys: ["End"] }], joiner: "/" },
          { label: "Reset to start", combos: [{ keys: ["R"] }] },
        ],
      },
      {
        name: "Canvas",
        items: [
          { label: "Move objects and arrows", combos: [{ keys: ["M"] }] },
          { label: "Pan", combos: [{ keys: ["V"] }, { keys: [], suffix: "drag empty space" }], joiner: "or" },
          { label: "Measure", combos: [{ keys: ["D"] }] },
          { label: "Zoom in / out", combos: [{ keys: ["+"] }, { keys: ["−"] }], joiner: "/" },
          { label: "Fit to motion", combos: [{ keys: ["0"] }, { keys: [], suffix: "double-click" }], joiner: "or" },
          { label: "Snap while dragging", combos: [{ keys: ["⇧"], suffix: "drag" }] },
          { label: "Cancel a drag", combos: [{ keys: ["Esc"] }] },
        ],
      },
    ],
    [
      {
        name: "Simulation",
        items: [
          { label: "Open / save", combos: [{ keys: ["⌘", "O"] }, { keys: ["⌘", "S"] }], joiner: "/" },
          { label: "Undo / redo", combos: [{ keys: ["⌘", "Z"] }, { keys: ["⇧", "⌘", "Z"] }], joiner: "/" },
          { label: "Library", combos: [{ keys: ["⌥", "⌘", "L"] }] },
          { label: "Inspector", combos: [{ keys: ["⌥", "⌘", "I"] }] },
          { label: "Show shortcuts", combos: [{ keys: ["?"] }] },
        ],
      },
      {
        name: "Number fields",
        items: [
          { label: "Nudge", combos: [{ keys: ["↑"] }, { keys: ["↓"] }], joiner: "/" },
          { label: "Nudge ×10 / ×0.1", combos: [{ keys: ["⇧"] }, { keys: ["⌥"] }], joiner: "/" },
          { label: "Commit / revert", combos: [{ keys: ["Return"] }, { keys: ["Esc"] }], joiner: "/" },
        ],
      },
      WORKSPACES,
    ],
  ];

  const COMPARE: Group[][] = [
    [
      {
        name: "Playback",
        items: [
          { label: "Play or pause", combos: [{ keys: ["Space"] }] },
          { label: "Step back", combos: [{ keys: ["←"] }, { keys: [","] }], joiner: "or" },
          { label: "Step forward", combos: [{ keys: ["→"] }, { keys: ["."] }], joiner: "or" },
          { label: "Clip start / end", combos: [{ keys: ["Home"] }, { keys: ["End"] }], joiner: "/" },
        ],
      },
      {
        name: "Video",
        items: [
          { label: "Go to a frame", combos: [{ keys: [], suffix: "click a mark or ring" }] },
          { label: "Seek from a graph", combos: [{ keys: [], suffix: "drag on the graph" }] },
          { label: "Zoom", combos: [{ keys: ["⌘"], suffix: "scroll" }, { keys: [], suffix: "pinch" }], joiner: "or" },
          { label: "Fit frame", combos: [{ keys: [], suffix: "double-click" }] },
        ],
      },
    ],
    [
      {
        name: "Comparison",
        items: [
          { label: "Undo / redo model change", combos: [{ keys: ["⌘", "Z"] }, { keys: ["⇧", "⌘", "Z"] }], joiner: "/" },
          { label: "Export comparison CSV", combos: [{ keys: ["⌘", "E"] }] },
          { label: "Inspector", combos: [{ keys: ["⌥", "⌘", "I"] }] },
          { label: "Open video / project", combos: [{ keys: ["⌘", "O"] }, { keys: ["⇧", "⌘", "O"] }], joiner: "/" },
          { label: "Show shortcuts", combos: [{ keys: ["?"] }] },
        ],
      },
      WORKSPACES,
    ],
  ];

  const VIDEO: Group[][] = [
    [
      {
        name: "Playback",
        items: [
          { label: "Play or pause", combos: [{ keys: ["Space"] }] },
          { label: "Step back", combos: [{ keys: ["←"] }, { keys: [","] }], joiner: "or" },
          { label: "Step forward", combos: [{ keys: ["→"] }, { keys: ["."] }], joiner: "or" },
          { label: "Clip start / end", combos: [{ keys: ["Home"] }, { keys: ["End"] }], joiner: "/" },
        ],
      },
      {
        name: "Tools",
        items: [
          { label: "Calibrate", combos: [{ keys: ["C"] }] },
          { label: "Axes", combos: [{ keys: ["A"] }] },
          { label: "Mark", combos: [{ keys: ["M"] }] },
          { label: "Auto-track", combos: [{ keys: ["T"] }] },
          { label: "Stop tracking", combos: [{ keys: ["Esc"] }] },
          {
            label: "Pan",
            combos: [{ keys: ["V"] }, { prefix: "hold", keys: ["Space"] }],
            joiner: "or",
          },
          { label: "Magnifier loupe", combos: [{ keys: ["L"] }] },
        ],
      },
    ],
    [
      {
        name: "Experiment",
        items: [
          {
            label: "Open video / project",
            combos: [{ keys: ["⌘", "O"] }, { keys: ["⇧", "⌘", "O"] }],
            joiner: "/",
          },
          {
            label: "Save / save as",
            combos: [{ keys: ["⌘", "S"] }, { keys: ["⇧", "⌘", "S"] }],
            joiner: "/",
          },
          { label: "Close experiment", combos: [{ keys: ["⌘", "W"] }] },
          { label: "Show shortcuts", combos: [{ keys: ["?"] }] },
        ],
      },
      {
        name: "Editing",
        items: [
          {
            label: "Undo / redo",
            combos: [{ keys: ["⌘", "Z"] }, { keys: ["⇧", "⌘", "Z"] }],
            joiner: "/",
          },
          {
            label: "Erase mark",
            combos: [{ keys: ["⌫"] }, { keys: [], suffix: "right-click" }],
            joiner: "or",
          },
          { label: "Snap axes to 15°", combos: [{ keys: ["⇧"], suffix: "drag" }] },
        ],
      },
      WORKSPACES,
    ],
  ];

  const COLUMNS = $derived(workspace === "simulation" ? SIMULATION : workspace === "compare" ? COMPARE : VIDEO);

  const KEY_NAMES: Record<string, string> = {
    "⌘": "Command",
    "⇧": "Shift",
    "⌥": "Option",
    "↑": "Up arrow",
    "↓": "Down arrow",
    "⌫": "Delete",
    "←": "Left arrow",
    "→": "Right arrow",
  };
</script>

<dialog
  bind:this={dialogEl}
  aria-labelledby="shortcuts-title"
  onclose={() => {
    if (dialogEl) dialogEl.returnValue = "";
    onClose();
  }}
  onpointerdown={(e) => {
    pressedOutside = isOutside(e);
  }}
  onpointerup={(e) => {
    if (pressedOutside && isOutside(e)) dialogEl?.close();
    pressedOutside = false;
  }}
  onpointercancel={() => {
    pressedOutside = false;
  }}
>
  <div class="sheet">
    <div class="sheet-head">
      <h1 id="shortcuts-title">
        Keyboard shortcuts
        <span class="scope">{workspace === "simulation" ? "Simulation" : workspace === "compare" ? "Compare" : "Video analysis"}</span>
      </h1>
      <form method="dialog">
        <!-- svelte-ignore a11y_autofocus -->
        <button type="submit" class="btn-ghost icon-btn close-btn" aria-label="Close shortcuts" autofocus>
          <Icons name="close" size={12} />
        </button>
      </form>
    </div>

    <div class="columns">
      {#each COLUMNS as column, ci (ci)}
        <div class="column">
          {#each column as g (g.name)}
            <section>
              <h2>{g.name}</h2>
              <dl>
                {#each g.items as item (item.label)}
                  <div class="row">
                    <dt>{item.label}</dt>
                    <dd>
                      {#each item.combos as combo, i (i)}
                        {#if i > 0}
                          <span class="joiner">{item.joiner ?? "/"}</span>
                        {/if}
                        <span class="combo">
                          {#if combo.prefix}
                            <span class="word">{combo.prefix}</span>
                          {/if}
                          {#each combo.keys as k, ki (ki)}
                            <kbd class="cap" class:wide={k.length > 1}>
                              {#if KEY_NAMES[k]}
                                <span aria-hidden="true">{k}</span><span class="sr-only">{KEY_NAMES[k]}</span>
                              {:else}
                                {k}
                              {/if}
                            </kbd>
                          {/each}
                          {#if combo.suffix}
                            <span class="word">{combo.suffix}</span>
                          {/if}
                        </span>
                      {/each}
                    </dd>
                  </div>
                {/each}
              </dl>
            </section>
          {/each}
        </div>
      {/each}
    </div>
  </div>
</dialog>

<style>
  dialog[open] {
    display: block;
  }

  dialog {
    width: 540px;
    max-width: min(540px, calc(100vw - 32px));
  }

  .sheet {
    padding: 14px 20px 20px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .sheet-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-right: -8px;
  }

  h1 {
    margin: 0;
    font-size: var(--text-md);
    font-weight: 600;
    color: var(--text-primary);
  }

  .scope {
    margin-left: 6px;
    font-weight: 400;
    color: var(--text-muted);
  }

  .close-btn {
    width: 24px;
    min-width: 24px;
    height: 24px;
    color: var(--text-muted);
  }

  .columns {
    display: grid;
    grid-template-columns: minmax(0, 1fr) max-content;
    gap: 0 32px;
  }

  .column {
    display: flex;
    flex-direction: column;
    gap: 18px;
    min-width: 0;
  }

  h2 {
    margin: 0 0 4px;
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--text-secondary);
  }

  dl {
    margin: 0;
    display: flex;
    flex-direction: column;
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 28px;
  }

  dt {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: var(--text-sm);
    color: var(--text-primary);
  }

  dd {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
  }

  .combo {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }

  .cap {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 20px;
    height: 20px;
    padding: 0 5px;
    font-family: var(--font-sans);
    font-size: var(--text-xs);
    font-weight: 500;
    line-height: 1;
    color: var(--text-primary);
    background: var(--bg-subtle);
    border: 1px solid var(--border-strong);
    border-bottom-width: 2px;
    border-radius: 4px;
  }

  .cap.wide {
    padding: 0 6px;
  }

  .joiner,
  .word {
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
</style>
