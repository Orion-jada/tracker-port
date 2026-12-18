import { createDesktopAdapter } from "./desktop";
import type { HostAdapter } from "./types";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function createUnavailableAdapter(): HostAdapter {
  const unavailable = () =>
    Promise.reject(
      "Desktop backend unavailable. Launch with `cargo run --locked -p tracker-desktop`."
    );
  return {
    isDesktop: false,
    invoke: unavailable as HostAdapter["invoke"],
    window: {
      async onCloseRequested() {
        return () => {};
      },
      async destroyWindow() {},
    },
  };
}

const web = import.meta.env.MODE === "chromebook" && !isTauriRuntime()
  ? await import("../browser/adapter")
  : null;

let cachedAdapter: HostAdapter | null = null;

export function getAdapter(): HostAdapter {
  if (!cachedAdapter) {
    cachedAdapter = isTauriRuntime() ? createDesktopAdapter() : web?.createBrowserAdapter() ?? createUnavailableAdapter();
  }
  return cachedAdapter;
}

export function setAdapterForTests(adapter: HostAdapter | null): void {
  cachedAdapter = adapter;
}
