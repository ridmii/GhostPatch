import { deriveFailureSignature } from "./signature.js";
import type {
  FailureSignature,
  NetworkFailure,
  RecordedStep,
  RecordingState,
  Session,
  UploadPayload,
} from "./types.js";

export interface BuildSessionInput {
  id: string;
  createdAt: string;
  appUrl: string;
  steps: RecordedStep[];
  failureSignature: FailureSignature;
  consoleErrors: string[];
  networkFailures: NetworkFailure[];
}

/** Assemble the lean session. The failure marker is the last recorded step (the "Bug happened" anchor). */
export function buildSession(input: BuildSessionInput): Session {
  if (input.steps.length === 0) throw new Error("Cannot build a session with no steps");
  return {
    id: input.id,
    createdAt: input.createdAt,
    appUrl: input.appUrl,
    steps: input.steps.map((s, i) => ({ id: `s${i}`, ...s })),
    failureMarkerStep: input.steps.length - 1,
    failureSignature: input.failureSignature,
    consoleErrors: input.consoleErrors,
    networkFailures: input.networkFailures,
  };
}

export function startRecording(args: { tabId: number; tabUrl: string }): RecordingState {
  const url = new URL(args.tabUrl);
  return {
    recording: true,
    tabId: args.tabId,
    appUrl: url.origin,
    steps: [{ type: "navigate", url: `${url.pathname}${url.search}` }],
    snapshots: [""],
    consoleErrors: [],
    networkFailures: [],
  };
}

export function recordStep(state: RecordingState, step: RecordedStep, snapshot: string): RecordingState {
  if (!state.recording) return state;
  const last = state.steps[state.steps.length - 1];
  // Typing fires one input event per keystroke; keep only the latest value per field.
  if (last.type === "type" && step.type === "type" && last.selector === step.selector) {
    return {
      ...state,
      steps: [...state.steps.slice(0, -1), step],
      snapshots: [...state.snapshots.slice(0, -1), snapshot],
    };
  }
  return { ...state, steps: [...state.steps, step], snapshots: [...state.snapshots, snapshot] };
}

export function recordConsoleError(state: RecordingState, text: string): RecordingState {
  return state.recording ? { ...state, consoleErrors: [...state.consoleErrors, text] } : state;
}

export function recordNetworkFailure(state: RecordingState, failure: NetworkFailure): RecordingState {
  return state.recording ? { ...state, networkFailures: [...state.networkFailures, failure] } : state;
}

/** webRequest event -> failure record, or null for noise (aborted requests, favicon, extension URLs). */
export function networkFailureFrom(d: { url: string; statusCode?: number; error?: string }): NetworkFailure | null {
  if (!/^https?:/.test(d.url)) return null;
  if (d.error === "net::ERR_ABORTED") return null;
  if (new URL(d.url).pathname === "/favicon.ico") return null;
  return { url: d.url, status: d.statusCode ?? 0 };
}

/** "Bug happened": derive the signature from what was captured and assemble the upload. */
export function finishRecording(
  state: RecordingState,
  args: { currentUrl: string; id: string; createdAt: string },
): UploadPayload {
  const session = buildSession({
    id: args.id,
    createdAt: args.createdAt,
    appUrl: state.appUrl,
    steps: state.steps,
    failureSignature: deriveFailureSignature(state.consoleErrors, args.currentUrl),
    consoleErrors: state.consoleErrors,
    networkFailures: state.networkFailures,
  });
  return { session, snapshots: state.snapshots };
}

/** How long "Bug happened" waits for a console error that has not reached the background worker yet. */
export const CONSOLE_ERROR_GRACE_MS = 500;

/** A bug session with zero console errors is suspicious; its error may still be in flight from the page. */
export const needsConsoleErrorGrace = (state: RecordingState): boolean =>
  state.recording && state.consoleErrors.length === 0;

export const dashboardLink = (backendUrl: string, sessionId: string): string =>
  `${backendUrl.replace(/\/+$/, "")}/#/sessions/${sessionId}`;
