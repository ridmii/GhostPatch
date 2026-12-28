import { chromium } from "playwright";
import { runSession } from "../runner/runner.js";
import type { ReplayResult, Session, Step } from "../types.js";

export const DEFAULT_MAX_TRIALS = 40;
export const DEFAULT_MAX_DURATION_MS = 90_000;
/** Tighter post-last-step wait for internal minimization trials (runner public default stays 3000ms). */
export const MINIMIZER_SIGNAL_WAIT_MS = 1_500;
/** Tighter per-step timeout for internal minimization trials (runner public default stays 2000ms). */
export const MINIMIZER_STEP_TIMEOUT_MS = 1_000;

export type ReplayFn = (trialSession: Session) => Promise<ReplayResult>;

export interface MinimizeOptions {
  baseUrl?: string;
  maxTrials?: number;
  maxDurationMs?: number;
  signalWaitMs?: number;
  stepTimeoutMs?: number;
  /** Optional override for deterministic unit testing without a browser. */
  replayFn?: ReplayFn;
}

export interface MinimizationTrial {
  trial: number;
  kind: "baseline" | "ddmin";
  /** Original 0-based step indices removed in this trial (empty for baseline). */
  removedIndices: number[];
  /** Original 0-based step indices kept in this trial. */
  remainingIndices: number[];
  status: "pass" | "fail" | "error";
  failureDetected: boolean;
  stepsExecuted: number;
  durationMs: number;
  decision: "baseline-fail" | "baseline-no-fail" | "accept" | "reject";
  reason: string;
}

export interface MinimizeResult {
  originalStepCount: number;
  minimalStepCount: number;
  /** Original 0-based step indices retained in the minimized sequence. */
  keptIndices: number[];
  minimalSession: Session;
  failureDetected: boolean;
  budgetExceeded: boolean;
  budgetReason?: string;
  trialsExecuted: number;
  durationMs: number;
  trials: MinimizationTrial[];
  lastReplay: ReplayResult;
}

interface IndexedStep {
  origIndex: number;
  step: Step;
}

/** Partition `items` into `n` contiguous non-empty chunks. */
export function splitChunks<T>(items: T[], n: number): T[][] {
  const chunks: T[][] = [];
  const base = Math.floor(items.length / n);
  const rem = items.length % n;
  let offset = 0;
  for (let i = 0; i < n; i++) {
    const size = base + (i < rem ? 1 : 0);
    chunks.push(items.slice(offset, offset + size));
    offset += size;
  }
  return chunks;
}

function buildTrialSession(session: Session, candidates: IndexedStep[]): Session {
  return {
    ...session,
    steps: candidates.map((c) => c.step),
    failureMarkerStep: Math.max(0, candidates.length - 1),
  };
}

/**
 * Only status === "fail" with failureDetected === true is a valid reproduction.
 * status === "error" (missing selector, timeout) is NEVER accepted as a valid shrink.
 */
function isValidReproduction(r: ReplayResult): boolean {
  return r.status === "fail" && r.failureDetected === true;
}

function formatIndexRanges(indices: number[]): string {
  if (indices.length === 0) return "none";
  const parts: string[] = [];
  let start = indices[0];
  let prev = indices[0];
  for (let i = 1; i < indices.length; i++) {
    if (indices[i] === prev + 1) {
      prev = indices[i];
    } else {
      parts.push(start === prev ? `${start}` : `${start}..${prev}`);
      start = prev = indices[i];
    }
  }
  parts.push(start === prev ? `${start}` : `${start}..${prev}`);
  return parts.join(",");
}

export function formatTrialLog(trials: MinimizationTrial[]): string[] {
  return trials.map((t) => {
    const tag = t.kind === "baseline" ? "baseline" : `remove [${formatIndexRanges(t.removedIndices)}]`;
    const status = t.status.toUpperCase().padEnd(5);
    return `#${String(t.trial).padStart(2)} ${tag.padEnd(18)} -> ${status} (${t.decision}, ${t.stepsExecuted}/${t.remainingIndices.length} steps, ${t.durationMs}ms) ${t.reason}`;
  });
}

/**
 * Delta debugging (ddmin) over session.steps[0..failureMarkerStep].
 *
 * Rules:
 * - Anchor rule: never propose removing steps with index > failureMarkerStep.
 * - Error rejection: status === "error" rejects removal and is logged.
 * - Determinism tie-break: try removing later chunks before earlier chunks.
 * - Budget: capped at maxTrials (default 40) AND maxDurationMs (default 90s); returns best-so-far with budgetExceeded: true.
 */
export async function minimizeSession(session: Session, opts: MinimizeOptions = {}): Promise<MinimizeResult> {
  const maxTrials = opts.maxTrials ?? DEFAULT_MAX_TRIALS;
  const maxDurationMs = opts.maxDurationMs ?? DEFAULT_MAX_DURATION_MS;
  const signalWaitMs = opts.signalWaitMs ?? MINIMIZER_SIGNAL_WAIT_MS;
  const stepTimeoutMs = opts.stepTimeoutMs ?? MINIMIZER_STEP_TIMEOUT_MS;
  const started = Date.now();
  const deadline = started + maxDurationMs;

  // Anchor rule: only consider steps[0..failureMarkerStep].
  const anchor = Math.min(Math.max(0, session.failureMarkerStep), session.steps.length - 1);
  let candidates: IndexedStep[] = session.steps.slice(0, anchor + 1).map((step, origIndex) => ({ origIndex, step }));
  const originalStepCount = candidates.length;

  const ownBrowser = !opts.replayFn;
  const browser = ownBrowser ? await chromium.launch() : undefined;
  const replay: ReplayFn =
    opts.replayFn ??
    ((trialSession) =>
      runSession(trialSession, {
        baseUrl: opts.baseUrl,
        browser,
        signalWaitMs,
        stepTimeoutMs,
      }));

  const trials: MinimizationTrial[] = [];
  const seen = new Set<string>();

  try {
    // 1. Baseline replay on steps[0..anchor].
    const baselineSession = buildTrialSession(session, candidates);
    const baselineIndices = candidates.map((c) => c.origIndex);
    seen.add(baselineIndices.join(","));
    const baseline = await replay(baselineSession);
    const baselineOk = isValidReproduction(baseline);

    trials.push({
      trial: 1,
      kind: "baseline",
      removedIndices: [],
      remainingIndices: baselineIndices,
      status: baseline.status,
      failureDetected: baseline.failureDetected,
      stepsExecuted: baseline.stepsExecuted,
      durationMs: baseline.durationMs,
      decision: baselineOk ? "baseline-fail" : "baseline-no-fail",
      reason: baselineOk
        ? baseline.failureReason ?? "failure reproduced"
        : baseline.errorMessage ?? "failure signature not reproduced",
    });

    // If the session does not reproduce the failure on baseline, do not waste any further trials.
    if (!baselineOk) {
      return {
        originalStepCount,
        minimalStepCount: originalStepCount,
        keptIndices: baselineIndices,
        minimalSession: session,
        failureDetected: false,
        budgetExceeded: false,
        trialsExecuted: trials.length,
        durationMs: Date.now() - started,
        trials,
        lastReplay: baseline,
      };
    }

    let lastFailureReplay: ReplayResult = baseline;
    let budgetExceeded = false;
    let budgetReason: string | undefined;

    // 2. ddmin loop with reverse chunk order (prefer removing later steps on tie).
    const tryRemove = async (
      removed: IndexedStep[],
      trialCandidates: IndexedStep[],
    ): Promise<"accept" | "reject" | "skip" | "budget"> => {
      if (trialCandidates.length === 0) return "skip";
      const key = trialCandidates.map((c) => c.origIndex).join(",");
      if (seen.has(key)) return "skip";

      if (trials.length >= maxTrials) {
        budgetExceeded = true;
        budgetReason = `trial cap (${maxTrials}) reached`;
        return "budget";
      }
      if (Date.now() >= deadline) {
        budgetExceeded = true;
        budgetReason = `time cap (${maxDurationMs}ms) reached`;
        return "budget";
      }

      seen.add(key);
      const res = await replay(buildTrialSession(session, trialCandidates));
      const accept = isValidReproduction(res);
      const reason =
        res.status === "error"
          ? `error rejected: ${res.errorMessage ?? "replay error"}`
          : accept
            ? res.failureReason ?? "failure reproduced"
            : "failure not reproduced";

      trials.push({
        trial: trials.length + 1,
        kind: "ddmin",
        removedIndices: removed.map((c) => c.origIndex),
        remainingIndices: trialCandidates.map((c) => c.origIndex),
        status: res.status,
        failureDetected: res.failureDetected,
        stepsExecuted: res.stepsExecuted,
        durationMs: res.durationMs,
        decision: accept ? "accept" : "reject",
        reason,
      });

      if (accept) {
        candidates = trialCandidates;
        lastFailureReplay = res;
        return "accept";
      }
      return "reject";
    };

    let n = 2;
    while (candidates.length >= 2 && !budgetExceeded) {
      if (n >= candidates.length) {
        // Single-element granularity: sweep right-to-left without re-testing already-kept suffixes on every shrink,
        // then repeat if any element was removed to confirm 1-minimality.
        let sweepReduced = false;
        for (let ci = candidates.length - 1; ci >= 0 && candidates.length >= 2; ci--) {
          const item = candidates[ci];
          const trialCandidates = candidates.filter((_, idx) => idx !== ci);
          const outcome = await tryRemove([item], trialCandidates);
          if (outcome === "budget") break;
          if (outcome === "accept") sweepReduced = true;
        }
        if (!sweepReduced) break;
        continue;
      }

      const chunks = splitChunks(candidates, n);
      let reduced = false;
      for (let ci = chunks.length - 1; ci >= 0; ci--) {
        const chunk = chunks[ci];
        const removedSet = new Set(chunk.map((c) => c.origIndex));
        const trialCandidates = candidates.filter((c) => !removedSet.has(c.origIndex));
        const outcome = await tryRemove(chunk, trialCandidates);
        if (outcome === "budget") break;
        if (outcome === "accept") {
          n = Math.max(n - 1, 2);
          reduced = true;
          break;
        }
      }

      if (budgetExceeded) break;
      if (!reduced) n = Math.min(n * 2, candidates.length);
    }

    return {
      originalStepCount,
      minimalStepCount: candidates.length,
      keptIndices: candidates.map((c) => c.origIndex),
      minimalSession: buildTrialSession(session, candidates),
      failureDetected: true,
      budgetExceeded,
      budgetReason,
      trialsExecuted: trials.length,
      durationMs: Date.now() - started,
      trials,
      lastReplay: lastFailureReplay,
    };
  } finally {
    if (browser) await browser.close();
  }
}
