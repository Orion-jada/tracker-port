/**
 * Document-level drag guard preventing accidental text selection, stuck cursors,
 * and orphaned pointer drags across macOS WKWebView and standard browsers.
 *
 * Components start a session on initiating `pointerdown` and call `session.end()`
 * on normal completion (`pointerup`), cancellation, or component destruction.
 * External interruptions (`lostpointercapture`, `window.blur`, `visibilitychange`,
 * or an unhandled bubble-phase `pointerup`/`pointercancel`) automatically clean up
 * and invoke `onCancel`.
 */

export interface DragOptions {
  /** Initiating pointer event; `preventDefault()` runs unless `preventDefault: false`. */
  event?: PointerEvent | null;
  /** Default true. Pass false for native `<input type="range">` controls. */
  preventDefault?: boolean;
  /** Element that should capture the pointer during the drag. */
  element?: Element | null;
  /** Pointer ID to capture; defaults to `event?.pointerId`. */
  pointerId?: number;
  /** Optional cursor enforced across the document while dragging. */
  cursor?: string | null;
  /** Called if the drag is interrupted externally (blur, lost capture, visibility hide). */
  onCancel?: () => void;
}

export interface DragSession {
  readonly active: boolean;
  setCursor(cursor: string | null): void;
  /** Idempotent cleanup for normal drag completion or component teardown. */
  end(): void;
}

interface InternalSession {
  active: boolean;
  element: Element | null;
  pointerId: number | null;
  cursor: string | null;
  preventMouseDefault: boolean;
  onCancel?: () => void;
  onLostCapture: () => void;
  cleanup: (cancelled: boolean) => void;
}

const activeSessions = new Set<InternalSession>();
let listenersAttached = false;

function hasDom(): boolean {
  return typeof document !== "undefined" && typeof window !== "undefined";
}

function preventSelect(e: Event): void {
  if (activeSessions.size > 0) {
    e.preventDefault();
  }
}

function preventDragStart(e: Event): void {
  if (activeSessions.size > 0) {
    e.preventDefault();
  }
}

/**
 * Cancel compatibility `mousedown` (which fires right after `pointerdown`) rather than
 * `pointerdown` itself so WebKit/WKWebView never initiates text selection while still
 * preserving `click` and `dblclick` synthesis on canvases and axes.
 */
function preventMouseSelection(e: MouseEvent): void {
  for (const s of activeSessions) {
    if (s.preventMouseDefault) {
      e.preventDefault();
      return;
    }
  }
}

function onWindowBlur(): void {
  cancelAllActiveDrags();
}

function onVisibilityChange(): void {
  if (typeof document !== "undefined" && (document.hidden || document.visibilityState === "hidden")) {
    cancelAllActiveDrags();
  }
}

function onWindowPointerDone(e: PointerEvent): void {
  if (activeSessions.size === 0) return;
  const targets = [...activeSessions].filter(
    (s) => s.pointerId === null || s.pointerId === e.pointerId
  );
  for (const s of targets) {
    s.cleanup(true);
  }
}

function attachGlobalListeners(): void {
  if (listenersAttached || !hasDom()) return;
  listenersAttached = true;
  document.addEventListener("mousedown", preventMouseSelection, true);
  document.addEventListener("selectstart", preventSelect, true);
  document.addEventListener("dragstart", preventDragStart, true);
  window.addEventListener("blur", onWindowBlur);
  document.addEventListener("visibilitychange", onVisibilityChange);
  // Bubble phase: component pointerup/pointercancel handlers run first and end normally.
  // Any session still active here lost its local target and is cancelled safely.
  window.addEventListener("pointerup", onWindowPointerDone, false);
  window.addEventListener("pointercancel", onWindowPointerDone, false);
}

function detachGlobalListeners(): void {
  if (!listenersAttached || !hasDom()) return;
  listenersAttached = false;
  document.removeEventListener("mousedown", preventMouseSelection, true);
  document.removeEventListener("selectstart", preventSelect, true);
  document.removeEventListener("dragstart", preventDragStart, true);
  window.removeEventListener("blur", onWindowBlur);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("pointerup", onWindowPointerDone, false);
  window.removeEventListener("pointercancel", onWindowPointerDone, false);
}

function syncDocumentState(): void {
  if (!hasDom()) return;
  const root = document.documentElement;
  if (activeSessions.size === 0) {
    delete root.dataset.dragging;
    delete root.dataset.dragCursor;
    root.style.removeProperty("--drag-cursor");
    detachGlobalListeners();
    return;
  }

  root.dataset.dragging = "true";
  let activeCursor: string | null = null;
  for (const s of activeSessions) {
    if (s.cursor) activeCursor = s.cursor;
  }
  if (activeCursor) {
    root.dataset.dragCursor = "true";
    root.style.setProperty("--drag-cursor", activeCursor);
  } else {
    delete root.dataset.dragCursor;
    root.style.removeProperty("--drag-cursor");
  }
  attachGlobalListeners();
}

export function beginDrag(opts: DragOptions = {}): DragSession {
  const { event = null, preventDefault = true, element = null, cursor = null, onCancel } = opts;
  const pointerId = opts.pointerId ?? event?.pointerId ?? null;

  // For non-mouse pointers (touch/pen) cancel pointerdown directly; for mouse pointers,
  // `preventMouseSelection` cancels the immediately-following `mousedown` so `dblclick` stays intact.
  if (preventDefault && event && event.cancelable && event.pointerType !== "mouse") {
    event.preventDefault();
  }

  // Clear any non-editable stale selection when beginning a drag so dragging never extends it.
  if (preventDefault && hasDom()) {
    try {
      const active = document.activeElement as HTMLElement | null;
      const inEditable =
        active &&
        (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable);
      if (!inEditable) {
        const sel = window.getSelection?.();
        if (sel && !sel.isCollapsed) {
          sel.removeAllRanges();
        }
      }
    } catch {
      // Ignore environments without full Selection support
    }
  }

  const internal: InternalSession = {
    active: true,
    element,
    pointerId,
    cursor,
    preventMouseDefault: preventDefault,
    onCancel,
    onLostCapture: () => {
      if (internal.active) {
        internal.cleanup(true);
      }
    },
    cleanup(cancelled: boolean) {
      if (!internal.active) return;
      internal.active = false;
      activeSessions.delete(internal);

      if (internal.element) {
        internal.element.removeEventListener("lostpointercapture", internal.onLostCapture);
        if (internal.pointerId !== null) {
          try {
            if (
              typeof internal.element.hasPointerCapture === "function" &&
              internal.element.hasPointerCapture(internal.pointerId)
            ) {
              internal.element.releasePointerCapture(internal.pointerId);
            }
          } catch {
            // Pointer capture may already have been released by the engine
          }
        }
      }

      syncDocumentState();

      if (cancelled) {
        internal.onCancel?.();
      }
    },
  };

  activeSessions.add(internal);

  if (element && pointerId !== null) {
    element.addEventListener("lostpointercapture", internal.onLostCapture);
    try {
      if (typeof element.setPointerCapture === "function") {
        element.setPointerCapture(pointerId);
      }
    } catch {
      // Synthetic events or detached elements in tests may not support capture
    }
  }

  syncDocumentState();

  return {
    get active() {
      return internal.active;
    },
    setCursor(next: string | null) {
      if (!internal.active) return;
      internal.cursor = next;
      syncDocumentState();
    },
    end() {
      internal.cleanup(false);
    },
  };
}

/** Cancels every active drag session and restores normal document selection/cursor state. */
export function cancelAllActiveDrags(): void {
  const snapshot = [...activeSessions];
  for (const s of snapshot) {
    s.cleanup(true);
  }
}

/** Current number of active drag sessions (for diagnostics and tests). */
export function activeDragCount(): number {
  return activeSessions.size;
}

export function isDragging(): boolean {
  return activeSessions.size > 0;
}

/** Resets global drag guard state without firing cancel callbacks (for test teardown). */
export function resetDragGuard(): void {
  for (const s of [...activeSessions]) {
    s.cleanup(false);
  }
  syncDocumentState();
}
