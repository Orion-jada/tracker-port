export type {
  Args,
  Axis,
  Calibration,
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
} from "../../../../api/tracker";

import type { LabInvoke } from "../../../../api/tracker";

export interface CloseGuard {
  onCloseRequested(handler: () => Promise<boolean>): Promise<() => void>;
  destroyWindow(): Promise<void>;
}

export interface HostAdapter {
  readonly isDesktop: boolean;
  invoke: LabInvoke;
  window: CloseGuard;
}
