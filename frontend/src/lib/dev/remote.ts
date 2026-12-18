/**
 * Development only (loaded when Vite's HMR client exists, never in a build): a fixed set
 * of UI actions the dev server can ask for, so the desktop app can be exercised from a
 * terminal while its window is in the background. See devRemote() in vite.config.ts.
 */
import { compareDocFor, comparePrefs } from "../compare/workspace.svelte";
import { mode, type WorkspaceMode } from "../state/mode.svelte";
import { workspace } from "../state/store.svelte";

type Args = Record<string, unknown> | null;

function find(args: Args): HTMLElement | null {
  const sel = typeof args?.selector === "string" ? args.selector : null;
  if (sel) return document.querySelector<HTMLElement>(sel);
  const label = typeof args?.label === "string" ? args.label.toLowerCase() : null;
  if (!label) return null;
  const all = [...document.querySelectorAll<HTMLElement>("button, [role=tab], [role=menuitem], [role=option], a, label, select, input")];
  const el =
    all.find((el) => (el.getAttribute("aria-label") ?? "").toLowerCase() === label) ??
    all.find((el) => (el.textContent ?? "").trim().toLowerCase() === label) ??
    all.find((el) => (el.textContent ?? "").trim().toLowerCase().includes(label)) ??
    null;
  // A <label> stands for its control
  return el instanceof HTMLLabelElement && el.control instanceof HTMLElement ? el.control : el;
}

function state() {
  const lab = workspace.active;
  const cmp = lab && mode.current === "compare" ? compareDocFor(lab) : null;
  return {
    mode: mode.current,
    sessions: workspace.sessions.map((s) => ({ session: s.session, title: s.title, frame: s.currentFrame })),
    active: lab?.session ?? null,
    compare: cmp
      ? {
          status: cmp.status,
          error: cmp.error,
          ready: cmp.ready,
          blocker: cmp.blocker?.kind ?? null,
          model: cmp.model.config.model.type,
          tracks: cmp.trackIds,
          range: cmp.range,
          frames: cmp.comparison?.samples.length ?? 0,
          dense: cmp.comparison?.dense_overlay_pixels?.length ?? 0,
          stats: cmp.comparison ? Object.fromEntries(Object.entries(cmp.comparison.stats).filter(([, v]) => v).map(([k, v]) => [k, { rms: v!.rms, r2: v!.r_squared }])) : null,
          derived: cmp.derived ? { method: cmp.derived.method, notes: cmp.derived.notes } : null,
          canUndo: cmp.model.canUndo,
        }
      : null,
    toasts: workspace.toasts.map((t) => `${t.kind}: ${t.text}`),
    tracks: lab
      ? lab.snapshot.tracks.map((t) => ({ id: t.id, name: t.name, marks: t.marks.length }))
      : [],
    revision: lab?.snapshot.history.revision ?? null,
    tracking: lab
      ? { active: lab.trackingActive, selection: lab.trackingSelectionIds, last: lab.lastTrackingBatch?.runs ?? null }
      : null,
    measurements: lab
      ? { view: lab.measurementView, sigma: lab.showUncertainty, unit: lab.measurements?.length_unit ?? null, loading: lab.measurementsLoading, error: lab.measurementsError }
      : null,
  };
}

async function run(cmd: string, args: Args): Promise<unknown> {
  switch (cmd) {
    case "state":
      return state();
    case "mode":
      mode.set(args?.value as WorkspaceMode);
      return state();
    case "open-example":
      await workspace.open(args?.tutorial ? "tutorial" : "example");
      return state();
    case "seek": {
      const lab = workspace.active;
      if (!lab) return { error: "no session" };
      lab.seekFrame(Number(args?.frame), "full");
      return { frame: lab.currentFrame };
    }
    case "click": {
      const el = find(args);
      if (!el) return { error: "not found" };
      el.click();
      return { clicked: el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 60) };
    }
    case "select": {
      const el = find(args);
      if (!(el instanceof HTMLSelectElement)) return { error: "not a select" };
      el.value = String(args?.value);
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { value: el.value };
    }
    case "type": {
      const el = find(args);
      if (!(el instanceof HTMLInputElement)) return { error: "not an input" };
      el.focus();
      el.value = String(args?.value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.blur();
      return { value: el.value };
    }
    case "key": {
      const init: KeyboardEventInit = {
        key: String(args?.key),
        code: typeof args?.code === "string" ? args.code : undefined,
        metaKey: !!args?.meta,
        shiftKey: !!args?.shift,
        altKey: !!args?.alt,
        bubbles: true,
        cancelable: true,
      };
      (document.activeElement ?? window).dispatchEvent(new KeyboardEvent("keydown", init));
      return state();
    }
    case "zoom": {
      // Emulates a smaller window for layout checks (the desktop window can't be resized remotely)
      const z = Number(args?.value) || 1;
      document.documentElement.style.zoom = z === 1 ? "" : String(z);
      window.dispatchEvent(new Event("resize"));
      return { cssWidth: Math.round(innerWidth / z), cssHeight: Math.round(innerHeight / z) };
    }
    case "compare-pref": {
      const key = String(args?.key);
      if (!(key in comparePrefs.snapshot())) return { error: `unknown pref ${key}` };
      (comparePrefs as unknown as Record<string, unknown>)[key] = args?.value;
      return comparePrefs.snapshot();
    }
    case "rects": {
      // Layout checks while the window is not on screen: where elements sit and what overflows
      const sel = String(args?.selector ?? "");
      const vw = window.innerWidth;
      return {
        viewport: { w: vw, h: window.innerHeight },
        items: [...document.querySelectorAll<HTMLElement>(sel)].slice(0, 40).map((el) => {
          const r = el.getBoundingClientRect();
          return {
            label: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60),
            x: Math.round(r.left),
            y: Math.round(r.top),
            w: Math.round(r.width),
            h: Math.round(r.height),
            offscreen: r.right > vw + 0.5 || r.left < -0.5,
            overflowX: el.scrollWidth > el.clientWidth + 1,
          };
        }),
      };
    }
    case "theme": {
      const btn = find({ selector: '[aria-label^="Switch to"]' });
      btn?.click();
      return { label: btn?.getAttribute("aria-label") };
    }
    default:
      return { error: `unknown command ${cmd}` };
  }
}

export function installDevRemote(): void {
  const hot = import.meta.hot;
  if (!hot) return;
  const isDesktop = "__TAURI_INTERNALS__" in window;
  hot.on("tp:dev", async (msg: { id: string; cmd: string; args: Args; target: string }) => {
    if ((msg.target === "desktop") !== isDesktop) return;
    let result: unknown;
    try {
      result = await run(msg.cmd, msg.args);
    } catch (err) {
      result = { error: String(err) };
    }
    hot.send("tp:dev-reply", { id: msg.id, result });
  });
}
