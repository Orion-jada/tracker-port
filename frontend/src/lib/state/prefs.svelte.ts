export type ToolMode = "mark" | "calibrate" | "axes" | "track" | "pan";
export type TableGroup = "kinematics" | "dynamics" | "rotation" | "smoothed" | "all" | "pixels";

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
}

export const prefs = new PrefsStore();
