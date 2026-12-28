import type { FailureSignature, Session, Step } from "../../../server/src/types.js";

export type { FailureSignature, Session, Step };

export type NetworkFailure = Session["networkFailures"][number];

/** A step before ids are assigned (ids are `s<index>`, assigned in buildSession). */
export type RecordedStep = Omit<Step, "id" | "domSnapshotId">;

export interface RecordingState {
  recording: boolean;
  tabId: number;
  appUrl: string;
  steps: RecordedStep[];
  /** snapshots[i] is document.documentElement.outerHTML captured for steps[i] ("" for the initial navigate). */
  snapshots: string[];
  consoleErrors: string[];
  networkFailures: NetworkFailure[];
}

export interface UploadPayload {
  session: Session;
  snapshots: string[];
}
