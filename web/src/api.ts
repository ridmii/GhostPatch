export interface Step {
  id: string;
  type: "navigate" | "click" | "type" | "keypress";
  selector?: string;
  url?: string;
  text?: string;
}

export interface FailureSignature {
  consoleErrorMatches?: string[];
  urlEquals?: string;
  selectorPresent?: string;
  selectorAbsent?: string;
}

export interface SessionSummary {
  id: string;
  createdAt: string;
  appUrl: string;
  status: string;
  steps: number;
  minimalSteps?: number;
  trialsExecuted?: number;
  minimizationDurationMs?: number;
  patchStatus?: string;
  model?: string;
}

export interface MinimizationTrial {
  trial: number;
  kind: "baseline" | "ddmin";
  removedIndices: number[];
  remainingIndices: number[];
  status: "pass" | "fail" | "error";
  failureDetected: boolean;
  stepsExecuted: number;
  durationMs: number;
  decision: string;
  reason: string;
}

export interface SessionDetailResponse {
  session: {
    id: string;
    createdAt: string;
    appUrl: string;
    status: string;
    steps: Step[];
    failureMarkerStep: number;
    failureSignature: FailureSignature;
    consoleErrors: string[];
    networkFailures: { url: string; status: number }[];
  };
  runs: {
    id: string;
    kind: string;
    status: string;
    stepsExecuted: number;
    failureDetected: boolean;
    durationMs: number;
    log: string[];
    errorMessage?: string;
    createdAt: string;
  }[];
  minimization?: {
    minimalSession: { steps: Step[]; failureMarkerStep: number };
    summary: {
      originalStepCount: number;
      minimalStepCount: number;
      keptIndices: number[];
      trialsExecuted: number;
      budgetExceeded: boolean;
      budgetReason?: string;
      durationMs: number;
      trials: MinimizationTrial[];
    };
  };
  generatedTest?: {
    filePath: string;
    testCode: string;
  };
  patch?: {
    id: string;
    sessionId: string;
    diff: string;
    cached: boolean;
    model: string;
    createdAt: string;
    verification: {
      status: string;
      beforePatchTestResult: string;
      afterPatchTestResult: string;
      otherTestsResult: string;
      bugToggleConfirmedOn: boolean;
      attempts: { attempt: number; cached: boolean; diff: string; guardPassed: boolean; guardReason?: string; applyError?: string; afterTestOutput?: string }[];
      appliedDiff?: string;
      otherTestsOutput?: string;
      errorMessage?: string;
    };
  };
}

export async function fetchSessions(): Promise<SessionSummary[]> {
  const res = await fetch("/sessions");
  if (!res.ok) throw new Error(`GET /sessions failed (${res.status})`);
  return res.json();
}

export async function fetchSessionDetail(id: string): Promise<SessionDetailResponse> {
  const res = await fetch(`/sessions/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`GET /sessions/${id} failed (${res.status})`);
  return res.json();
}

export async function rerunPipeline(id: string, opts: { forceMinimize?: boolean } = {}) {
  const res = await fetch(`/sessions/${encodeURIComponent(id)}/rerun`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(opts),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `POST /sessions/${id}/rerun failed (${res.status})`);
  return data;
}

export async function seedDemoSession(): Promise<{ id: string }> {
  const res = await fetch("/demo/seed", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `POST /demo/seed failed (${res.status})`);
  return data;
}

export async function toggleDemoBug(): Promise<{ bugEnabled: boolean }> {
  const res = await fetch("/demo/toggle-bug", { method: "POST" });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Toggle failed (${res.status})`);
  return data;
}
