import assert from "node:assert/strict";
import { test } from "node:test";
import { minimizeSession, type ReplayFn } from "../src/minimizer/minimizer.js";
import type { ReplayResult, Session, Step } from "../src/types.js";

function makeSession(ids: string[], failureMarkerStep = ids.length - 1): Session {
  const steps: Step[] = ids.map((id) => ({ id, type: "click", selector: `#${id}` }));
  return {
    id: "unit-session",
    createdAt: "2026-12-28T00:00:00.000Z",
    appUrl: "http://localhost:3100",
    steps,
    failureMarkerStep,
    failureSignature: { urlEquals: "/error" },
    consoleErrors: [],
    networkFailures: [],
  };
}

function replayResult(
  status: ReplayResult["status"],
  stepsExecuted: number,
  extra: Partial<ReplayResult> = {},
): ReplayResult {
  return {
    status,
    failureDetected: status === "fail",
    stepsExecuted,
    consoleErrors: [],
    log: [],
    durationMs: 1,
    ...extra,
  };
}

test("ddmin shrinks noisy sequence to minimal essential subset", async () => {
  const session = makeSession(["nav", "noise1", "login", "noise2", "a", "b", "c", "noise3", "checkout"]);
  const required = new Set(["nav", "login", "a", "b", "c", "checkout"]);
  const replayFn: ReplayFn = async (s) => {
    const ids = new Set(s.steps.map((st) => st.id));
    const ok = [...required].every((r) => ids.has(r));
    return replayResult(ok ? "fail" : "pass", s.steps.length);
  };
  const res = await minimizeSession(session, { replayFn });
  assert.equal(res.failureDetected, true);
  assert.deepEqual(
    res.minimalSession.steps.map((s) => s.id),
    ["nav", "login", "a", "b", "c", "checkout"],
  );
  assert.deepEqual(res.keptIndices, [0, 2, 4, 5, 6, 8]);
});

test("anchor rule: never proposes removing steps after failureMarkerStep", async () => {
  const session = makeSession(["a", "noise", "b", "after1", "after2"], 2);
  const replayFn: ReplayFn = async (s) => {
    const ids = new Set(s.steps.map((st) => st.id));
    assert.ok(!ids.has("after1") && !ids.has("after2"), "trailing steps after anchor must not be replayed");
    return replayResult(ids.has("a") && ids.has("b") ? "fail" : "pass", s.steps.length);
  };
  const res = await minimizeSession(session, { replayFn });
  assert.equal(res.originalStepCount, 3);
  assert.deepEqual(res.keptIndices, [0, 2]);
  for (const t of res.trials) {
    assert.ok(t.removedIndices.every((idx) => idx <= 2), "must never propose removing index > failureMarkerStep");
  }
});

test("error status rejects removal even if failureDetected is erroneously true, and minimizer continues", async () => {
  const session = makeSession(["prereq", "noise", "trigger"]);
  const replayFn: ReplayFn = async (s) => {
    const ids = new Set(s.steps.map((st) => st.id));
    if (!ids.has("prereq")) {
      return replayResult("error", 0, { failureDetected: true, errorMessage: "selector missing" });
    }
    return replayResult(ids.has("trigger") ? "fail" : "pass", s.steps.length);
  };
  const res = await minimizeSession(session, { replayFn });
  assert.equal(res.failureDetected, true);
  assert.deepEqual(
    res.minimalSession.steps.map((s) => s.id),
    ["prereq", "trigger"],
  );
  const errTrial = res.trials.find((t) => t.status === "error");
  assert.ok(errTrial, "should record the error trial");
  assert.equal(errTrial.decision, "reject");
});

test("determinism tie-break: prefers removing later steps when removals are equally valid", async () => {
  // Any 2 of [item1, item2, item3] plus checkout trigger the bug. Prefer removing item3 (later).
  const session = makeSession(["item1", "item2", "item3", "checkout"]);
  const replayFn: ReplayFn = async (s) => {
    const ids = new Set(s.steps.map((st) => st.id));
    const itemCount = ["item1", "item2", "item3"].filter((x) => ids.has(x)).length;
    return replayResult(ids.has("checkout") && itemCount >= 2 ? "fail" : "pass", s.steps.length);
  };
  const res = await minimizeSession(session, { replayFn });
  assert.deepEqual(
    res.minimalSession.steps.map((s) => s.id),
    ["item1", "item2", "checkout"],
  );
});

test("non-failing baseline returns unchanged with no wasted trials", async () => {
  const session = makeSession(["a", "b", "c", "d"]);
  let calls = 0;
  const replayFn: ReplayFn = async (s) => {
    calls++;
    return replayResult("pass", s.steps.length);
  };
  const res = await minimizeSession(session, { replayFn });
  assert.equal(res.failureDetected, false);
  assert.equal(calls, 1);
  assert.equal(res.trialsExecuted, 1);
  assert.deepEqual(res.minimalSession, session);
});

test("trial cap stops cleanly and returns best-so-far with budgetExceeded: true", async () => {
  const session = makeSession(["n1", "n2", "n3", "n4", "n5", "n6", "req1", "req2"]);
  const replayFn: ReplayFn = async (s) => {
    const ids = new Set(s.steps.map((st) => st.id));
    return replayResult(ids.has("req1") && ids.has("req2") ? "fail" : "pass", s.steps.length);
  };
  const res = await minimizeSession(session, { replayFn, maxTrials: 3 });
  assert.equal(res.budgetExceeded, true);
  assert.equal(res.failureDetected, true);
  assert.equal(res.trialsExecuted, 3);
  assert.ok(res.minimalStepCount < res.originalStepCount, "should return best-so-far shrink");
});
