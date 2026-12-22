import { DEFAULT_PNG_WIDTH, PNG_WIDTHS, type PngWidth } from "../plots/pngSize";

export type ToolMode = "mark" | "calibrate" | "axes" | "track" | "pan";
export type TableGroup = "kinematics" | "dynamics" | "rotation" | "smoothed" | "all" | "pixels";

const PNG_KEY = "graph-png-width";

function initialPngWidth(): PngWidth {
  try {
    const saved = Number(localStorage.getItem(PNG_KEY));
    return PNG_WIDTHS.find((w) => w === saved) ?? DEFAULT_PNG_WIDTH;
  } catch {
    return DEFAULT_PNG_WIDTH;
  }
}

class PrefsStore {
  tool = $state<ToolMode>("mark");
  autoAdvance = $state<boolean>(true);
  showTrajectory = $state<boolean>(true);
  showAxes = $state<boolean>(true);
  showRuler = $state<boolean>(true);
  showGrid = $state<boolean>(false);
  showVectors = $state<boolean>(false);
  showLoupe = $state<boolean>(true);
  splitGraphs = $state<boolean>(false);
  tableGroup = $state<TableGroup>("kinematics");
  playbackSpeed = $state<number>(1);
  leftPaneRatio = $state<number>(0.55);
  graphPaneRatio = $state<number>(0.58);
  /** Width in pixels of saved and copied graph images. */
  pngWidth = $state<PngWidth>(initialPngWidth());

  setPngWidth(width: PngWidth): void {
    this.pngWidth = width;
    try {
      localStorage.setItem(PNG_KEY, String(width));
    } catch {
      // Still applies until the app closes
    }
  }
}

export const prefs = new PrefsStore();
