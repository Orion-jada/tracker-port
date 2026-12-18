import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activeDragCount,
  beginDrag,
  cancelAllActiveDrags,
  isDragging,
  resetDragGuard,
} from "../dragGuard";

type Listener = (e: Event) => void;

class MockEventTarget {
  private listeners = new Map<string, { fn: Listener; capture: boolean }[]>();

  addEventListener(type: string, fn: Listener, opts?: boolean | AddEventListenerOptions) {
    const capture = typeof opts === "boolean" ? opts : !!opts?.capture;
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener, opts?: boolean | EventListenerOptions) {
    const capture = typeof opts === "boolean" ? opts : !!opts?.capture;
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((entry) => !(entry.fn === fn && entry.capture === capture))
    );
  }

  dispatch(type: string, init: Record<string, unknown> = {}) {
    let defaultPrevented = false;
    const event = {
      type,
      ...init,
      preventDefault() {
        defaultPrevented = true;
      },
      get defaultPrevented() {
        return defaultPrevented;
      },
    } as unknown as Event;

    const list = [...(this.listeners.get(type) ?? [])];
    for (const entry of list) {
      entry.fn(event);
    }
    return { event, defaultPrevented };
  }

  listenerCount(type?: string): number {
    if (type) return this.listeners.get(type)?.length ?? 0;
    let total = 0;
    for (const list of this.listeners.values()) total += list.length;
    return total;
  }
}

class MockElement extends MockEventTarget {
  captured = new Set<number>();
  setPointerCapture(id: number) {
    this.captured.add(id);
  }
  hasPointerCapture(id: number) {
    return this.captured.has(id);
  }
  releasePointerCapture(id: number) {
    this.captured.delete(id);
  }
}

describe("dragGuard: document drag lock & cleanup", () => {
  let mockWin: MockEventTarget & { getSelection: () => { removeAllRanges: () => void; isCollapsed: boolean } };
  let mockDoc: MockEventTarget & {
    visibilityState: string;
    documentElement: {
      dataset: Record<string, string | undefined>;
      style: {
        vars: Map<string, string>;
        setProperty: (k: string, v: string) => void;
        removeProperty: (k: string) => void;
      };
    };
  };
  let removeAllRangesSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    removeAllRangesSpy = vi.fn();
    mockWin = Object.assign(new MockEventTarget(), {
      getSelection: () => ({
        isCollapsed: false,
        removeAllRanges: removeAllRangesSpy,
      }),
    });
    const styleVars = new Map<string, string>();
    mockDoc = Object.assign(new MockEventTarget(), {
      visibilityState: "visible",
      documentElement: {
        dataset: {} as Record<string, string | undefined>,
        style: {
          vars: styleVars,
          setProperty(k: string, v: string) {
            styleVars.set(k, v);
          },
          removeProperty(k: string) {
            styleVars.delete(k);
          },
        },
      },
    });
    vi.stubGlobal("window", mockWin);
    vi.stubGlobal("document", mockDoc);
    resetDragGuard();
  });

  afterEach(() => {
    resetDragGuard();
    vi.unstubAllGlobals();
  });

  it("activates document drag state, suppresses selection events, and cleans up completely on end()", () => {
    const el = new MockElement();
    const pointerEvent = {
      pointerId: 7,
      pointerType: "mouse",
      preventDefault: vi.fn(),
    } as unknown as PointerEvent;

    const session = beginDrag({
      event: pointerEvent,
      element: el as unknown as Element,
      cursor: "col-resize",
    });

    expect(isDragging()).toBe(true);
    expect(activeDragCount()).toBe(1);
    expect(mockDoc.documentElement.dataset.dragging).toBe("true");
    expect(mockDoc.documentElement.dataset.dragCursor).toBe("true");
    expect(mockDoc.documentElement.style.vars.get("--drag-cursor")).toBe("col-resize");
    expect(el.hasPointerCapture(7)).toBe(true);
    expect(removeAllRangesSpy).toHaveBeenCalledTimes(1);
    // Mouse pointerdown is NOT preventDefault'd so dblclick keeps working in WebKit;
    // selection is blocked via capture-phase mousedown + selectstart + dragstart instead.
    expect(pointerEvent.preventDefault).not.toHaveBeenCalled();

    // Selection, native drag, and compatibility mousedown are blocked while dragging
    expect(mockDoc.dispatch("selectstart").defaultPrevented).toBe(true);
    expect(mockDoc.dispatch("dragstart").defaultPrevented).toBe(true);
    expect(mockDoc.dispatch("mousedown").defaultPrevented).toBe(true);

    session.end();
    // Idempotent second end()
    session.end();

    expect(isDragging()).toBe(false);
    expect(activeDragCount()).toBe(0);
    expect(mockDoc.documentElement.dataset.dragging).toBeUndefined();
    expect(mockDoc.documentElement.dataset.dragCursor).toBeUndefined();
    expect(mockDoc.documentElement.style.vars.has("--drag-cursor")).toBe(false);
    expect(el.hasPointerCapture(7)).toBe(false);
    expect(mockWin.listenerCount()).toBe(0);
    expect(mockDoc.listenerCount()).toBe(0);
    expect(el.listenerCount()).toBe(0);

    // After drag ends, intentional text selection is never blocked
    expect(mockDoc.dispatch("selectstart").defaultPrevented).toBe(false);
    expect(mockDoc.dispatch("mousedown").defaultPrevented).toBe(false);
  });

  it("cleans up stuck drags on lostpointercapture, window blur, visibilitychange, and pointercancel", () => {
    // 1. lostpointercapture
    const el1 = new MockElement();
    const onCancel1 = vi.fn();
    beginDrag({
      event: { pointerId: 1, pointerType: "mouse", preventDefault: vi.fn() } as unknown as PointerEvent,
      element: el1 as unknown as Element,
      cursor: "grabbing",
      onCancel: onCancel1,
    });
    el1.dispatch("lostpointercapture", { pointerId: 1 });
    expect(onCancel1).toHaveBeenCalledTimes(1);
    expect(isDragging()).toBe(false);
    expect(mockDoc.documentElement.dataset.dragging).toBeUndefined();

    // 2. window blur
    const onCancel2 = vi.fn();
    beginDrag({
      event: { pointerId: 2, pointerType: "mouse", preventDefault: vi.fn() } as unknown as PointerEvent,
      cursor: "ew-resize",
      onCancel: onCancel2,
    });
    mockWin.dispatch("blur");
    expect(onCancel2).toHaveBeenCalledTimes(1);
    expect(isDragging()).toBe(false);

    // 3. visibilitychange to hidden
    const onCancel3 = vi.fn();
    beginDrag({
      event: { pointerId: 3, pointerType: "touch", preventDefault: vi.fn() } as unknown as PointerEvent,
      onCancel: onCancel3,
    });
    mockDoc.visibilityState = "hidden";
    mockDoc.dispatch("visibilitychange");
    expect(onCancel3).toHaveBeenCalledTimes(1);
    expect(isDragging()).toBe(false);

    // 4. fallback window pointerup / pointercancel when component misses pointerup
    const onCancel4 = vi.fn();
    beginDrag({
      event: { pointerId: 4, pointerType: "mouse", preventDefault: vi.fn() } as unknown as PointerEvent,
      onCancel: onCancel4,
    });
    mockWin.dispatch("pointercancel", { pointerId: 4 });
    expect(onCancel4).toHaveBeenCalledTimes(1);
    expect(isDragging()).toBe(false);

    // 5. fallback window pointerup for matching pointerId only
    const onCancel5 = vi.fn();
    beginDrag({
      event: { pointerId: 5, pointerType: "mouse", preventDefault: vi.fn() } as unknown as PointerEvent,
      onCancel: onCancel5,
    });
    mockWin.dispatch("pointerup", { pointerId: 99 }); // unrelated pointer ignored
    expect(isDragging()).toBe(true);
    mockWin.dispatch("pointerup", { pointerId: 5 });
    expect(onCancel5).toHaveBeenCalledTimes(1);
    expect(isDragging()).toBe(false);
  });

  it("ref-counts overlapping drags and restores previous cursor until all finish", () => {
    const a = beginDrag({ cursor: "grabbing" });
    const b = beginDrag({ cursor: "col-resize" });
    expect(activeDragCount()).toBe(2);
    expect(mockDoc.documentElement.style.vars.get("--drag-cursor")).toBe("col-resize");

    b.end();
    expect(activeDragCount()).toBe(1);
    expect(isDragging()).toBe(true);
    expect(mockDoc.documentElement.style.vars.get("--drag-cursor")).toBe("grabbing");

    cancelAllActiveDrags();
    expect(activeDragCount()).toBe(0);
    expect(isDragging()).toBe(false);
    expect(mockDoc.documentElement.dataset.dragging).toBeUndefined();
    a.end(); // safe no-op after cancelAll
    expect(activeDragCount()).toBe(0);
  });
});
