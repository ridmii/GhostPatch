export type StepType = "navigate" | "click" | "type" | "keypress";

export interface Step {
  id: string;
  type: StepType;
  /** Playwright selector string: [data-testid="x"], #id, [name="x"], role=button[name="Y"], or a CSS path. */
  selector?: string;
  /** navigate: URL or path. */
  url?: string;
  /** type: text to enter. keypress: key name, e.g. "Enter". */
  text?: string;
  domSnapshotId?: string;
}

export interface FailureSignature {
  /** Any console error containing any of these substrings satisfies this condition. */
  consoleErrorMatches?: string[];
  /** Current URL path must equal this value. */
  urlEquals?: string;
  selectorPresent?: string;
  selectorAbsent?: string;
}

export interface Session {
  id: string;
  createdAt: string;
  appUrl: string;
  steps: Step[];
  /** Index of the step at which "Bug happened" was clicked. */
  failureMarkerStep: number;
  failureSignature: FailureSignature;
  consoleErrors: string[];
  networkFailures: { url: string; status: number }[];
}

export interface ReplayLogEntry {
  kind: "reset" | "step" | "detector";
  /** Step index for kind "step"; the index after which the detector ran for kind "detector". */
  index?: number;
  action: string;
  target?: string;
  ok: boolean;
  startedAt: string;
  endedAt: string;
  detail?: string;
}

export interface ReplayResult {
  /** "fail" = failure signature reproduced; "pass" = all steps ran, no signature; "error" = replay could not complete. */
  status: "pass" | "fail" | "error";
  failureDetected: boolean;
  stepsExecuted: number;
  failureReason?: string;
  matchedConsoleError?: string;
  errorMessage?: string;
  consoleErrors: string[];
  log: ReplayLogEntry[];
  durationMs: number;
}
