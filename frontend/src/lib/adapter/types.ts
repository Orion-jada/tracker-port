export type {
  Args,
  AutoFit,
  AutoRequest,
  AutoSegment,
  Axis,
  Calibration,
  CameraRegion,
  Clip,
  CurveFit,
  CurveRequest,
  CurveSummary,
  Edit,
  Fit,
  FitModel,
  FitStatistics,
  FitTarget,
  History,
  Interval,
  LabInvoke,
  LengthGuide,
  Mark,
  MeasurementOptions,
  MeasurementRow,
  Measurements,
  Mechanics,
  Media,
  Model,
  Opened,
  Point,
  PolynomialFit,
  Query,
  QueryResult,
  RecoveryEntry,
  ResultFor,
  Returns,
  Ruler,
  Sample,
  SinusoidalFit,
  Snapshot,
  Source,
  Timestamp,
  Track,
  Tracked,
  TrackedBatch,
  TrackInfo,
  TrackingOptions,
  TrackingStop,
  Version,
  View,
  ViewGuides,
} from "../../../../api/tracker";

import type { LabInvoke, Opened } from "../../../../api/tracker";

export interface CloseGuard {
  onCloseRequested(handler: () => Promise<boolean>): Promise<() => void>;
  destroyWindow(): Promise<void>;
}

/** Display-only frames. A paused measurement always goes through lab_frame. */
export interface VideoPlayback {
  drawThrough(target: number): { frame: number; canvas: HTMLCanvasElement } | null;
  close(): void;
}

export interface HostAdapter {
  readonly isDesktop: boolean;
  openSample?(file: File, lightweight: boolean, signal: AbortSignal, project?: string): Promise<Opened>;
  startPlayback?(session: number, first: number, last: number, stride: number): VideoPlayback;
  invoke: LabInvoke;
  window: CloseGuard;
}
