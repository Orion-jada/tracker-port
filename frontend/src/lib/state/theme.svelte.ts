export type ColorSchemePref = "system" | "light" | "dark";

const STORAGE_KEY = "color-scheme";

function readStored(): ColorSchemePref {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "light" || v === "dark") return v;
  } catch {
    // Ignore storage access errors
  }
  return "system";
}

function querySystemDark(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

class ThemeStore {
  preference = $state<ColorSchemePref>("system");
  systemDark = $state<boolean>(false);
  /** Incremented whenever resolved theme changes so Canvas views repaint */
  revision = $state<number>(0);

  resolvedDark = $derived(
    this.preference === "dark" || (this.preference === "system" && this.systemDark)
  );

  constructor() {
    if (typeof window === "undefined") return;
    this.preference = readStored();
    this.systemDark = querySystemDark();
    this.applyMeta();

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onMqChange = (e: MediaQueryListEvent) => {
      this.systemDark = e.matches;
      this.revision += 1;
    };
    mq.addEventListener("change", onMqChange);

    window.addEventListener("storage", (e) => {
      if (e.key === STORAGE_KEY) {
        this.preference = readStored();
        this.applyMeta();
        this.revision += 1;
      }
    });
  }

  private applyMeta(): void {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute("content", this.preference === "system" ? "light dark" : this.preference);
    }
  }

  set(pref: ColorSchemePref): void {
    this.preference = pref;
    try {
      if (pref === "system") {
        localStorage.removeItem(STORAGE_KEY);
      } else {
        localStorage.setItem(STORAGE_KEY, pref);
      }
    } catch {
      // Ignore storage errors
    }
    this.applyMeta();
    this.revision += 1;
  }

  /**
   * Two-state toggle following Modern Web Guidance:
   * Targets the opposite of the currently rendered scheme.
   * Reverts to system (removes stored override) when target matches system.
   */
  toggle(): void {
    const target: "light" | "dark" = this.resolvedDark ? "light" : "dark";
    const system: "light" | "dark" = this.systemDark ? "dark" : "light";
    if (target === system) {
      this.set("system");
    } else {
      this.set(target);
    }
  }
}

export const theme = new ThemeStore();
