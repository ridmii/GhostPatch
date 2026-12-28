import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { createApp } from "../demo-app/src/app.js";
import { buildServer } from "../server/src/app.js";
import { formatTrialLog, minimizeSession, type MinimizeResult } from "../server/src/minimizer/minimizer.js";
import { Store } from "../server/src/store.js";
import type { Session } from "../server/src/types.js";
import { runServerTests } from "./run-server-tests.js";

const checks: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });

const loadFixture = (name: string): Session =>
  JSON.parse(readFileSync(new URL(`../server/fixtures/${name}`, import.meta.url), "utf8"));

async function resolveDemoApp(): Promise<{ baseUrl: string; close: () => void }> {
  const envUrl = process.env.GHOSTPATCH_DEMO_URL;
  if (envUrl) return { baseUrl: envUrl.replace(/\/+$/, ""), close: () => undefined };
  try {
    const res = await fetch("http://localhost:3100/__reset", { method: "POST", signal: AbortSignal.timeout(1000) });
    if (res.ok) return { baseUrl: "http://localhost:3100", close: () => undefined };
  } catch {
    // Fall back to an in-process demo app so `npm run demo-phase-4` works standalone too.
  }
  const port = 3197;
  const server: Server = await new Promise((resolve) => {
    const s = createApp({ bugEnabled: true }).listen(port, () => resolve(s));
  });
  return { baseUrl: `http://localhost:${port}`, close: () => server.close() };
}

async function runViaFreshBackend(session: Session, baseUrl: string): Promise<MinimizeResult> {
  const store = new Store(":memory:");
  const api = buildServer(store);
  try {
    const snapshots = session.steps.map(() => "");
    const up = await api.inject({
      method: "POST",
      url: "/sessions",
      payload: { session, snapshots },
    });
    if (up.statusCode !== 201) throw new Error(`POST /sessions failed: ${up.statusCode} ${up.body}`);
    const min = await api.inject({
      method: "POST",
      url: `/sessions/${session.id}/minimize`,
      payload: { baseUrl },
    });
    if (min.statusCode !== 200) throw new Error(`POST /sessions/:id/minimize failed: ${min.statusCode} ${min.body}`);
    return min.json() as MinimizeResult;
  } finally {
    await api.close();
    store.close();
  }
}

async function main() {
  // 0. Server unit tests (pure ddmin logic).
  const unit = runServerTests();
  const pass = /ℹ pass (\d+)/.exec(unit.output)?.[1] ?? "?";
  const fail = /ℹ fail (\d+)/.exec(unit.output)?.[1] ?? "?";
  console.log(unit.output.split("\n").filter((l) => /^\s*(✔|✖|ℹ (tests|pass|fail))/.test(l)).join("\n"));
  check(`unit tests (pass=${pass}, fail=${fail})`, unit.ok, unit.output.slice(-2000));

  const demo = await resolveDemoApp();
  const baseUrl = demo.baseUrl;
  console.log(`\nUsing demo app at ${baseUrl}`);

  try {
    await fetch(`${baseUrl}/__toggle-bug?set=on`);

    // Case 1: Minimizable 14-step fixture -> shrinks to <= 8 steps, failureDetected: true, stepsExecuted matches final length.
    const noisy = loadFixture("checkout-bug-with-noise.session.json");
    const case1 = await runViaFreshBackend(noisy, baseUrl);
    console.log(`\n=== Case 1: 14-step noisy fixture (${case1.originalStepCount} -> ${case1.minimalStepCount} steps, ${case1.trialsExecuted} trials, ${case1.durationMs}ms)`);
    console.log(`    kept original indices: [${case1.keptIndices.join(", ")}]`);
    console.log(`    kept step ids: [${case1.minimalSession.steps.map((s) => s.id).join(", ")}]`);
    console.log("    intermediate trial log:");
    for (const line of formatTrialLog(case1.trials)) console.log(`      ${line}`);

    check(
      "Case 1: 14-step fixture shrinks to <= 8 steps and reproduces",
      case1.failureDetected && case1.minimalStepCount <= 8 && case1.lastReplay.stepsExecuted === case1.minimalStepCount,
      `minimal=${case1.minimalStepCount}, failureDetected=${case1.failureDetected}, stepsExecuted=${case1.lastReplay.stepsExecuted}`,
    );
    check(
      `Case 7 (Time): Case 1 completed in ${case1.durationMs}ms (< 60000ms)`,
      case1.durationMs < 60_000,
      `${case1.durationMs}ms`,
    );

    // Case 2: Original 8-step fixture -> returns 8 steps unchanged, failureDetected: true.
    const original = loadFixture("checkout-bug.session.json");
    const case2 = await runViaFreshBackend(original, baseUrl);
    console.log(`\n=== Case 2: 8-step irreducible fixture (${case2.originalStepCount} -> ${case2.minimalStepCount} steps, ${case2.trialsExecuted} trials, ${case2.durationMs}ms)`);
    check(
      "Case 2: 8-step fixture stays 8 steps (no false removals)",
      case2.failureDetected && case2.minimalStepCount === 8 && case2.lastReplay.stepsExecuted === 8,
      `minimal=${case2.minimalStepCount}, failureDetected=${case2.failureDetected}`,
    );

    // Case 3: Determinism — run Case 1 three times from fresh backend state; identical minimal sequence each time.
    const det2 = await runViaFreshBackend(noisy, baseUrl);
    const det3 = await runViaFreshBackend(noisy, baseUrl);
    const seq1 = case1.keptIndices.join(",");
    const seq2 = det2.keptIndices.join(",");
    const seq3 = det3.keptIndices.join(",");
    console.log(`\n=== Case 3: Determinism across 3 fresh runs -> [${seq1}] | [${seq2}] | [${seq3}] (${case1.durationMs}ms, ${det2.durationMs}ms, ${det3.durationMs}ms)`);
    check("Case 3: 3 runs produce identical minimal sequence", seq1 === seq2 && seq2 === seq3, `${seq1} vs ${seq2} vs ${seq3}`);

    // Case 4: Non-failing session (2-item control) -> returns unchanged, failureDetected: false, no wasted trials.
    const nonFailing: Session = {
      ...original,
      id: "control-2-items",
      steps: original.steps.filter((s) => s.id !== "s6"),
      failureMarkerStep: 6,
    };
    const case4 = await minimizeSession(nonFailing, { baseUrl });
    console.log(`\n=== Case 4: Non-failing control (failureDetected=${case4.failureDetected}, trials=${case4.trialsExecuted}, steps=${case4.minimalStepCount})`);
    check(
      "Case 4: non-failing session returns unchanged with 1 trial",
      !case4.failureDetected && case4.trialsExecuted === 1 && case4.minimalStepCount === nonFailing.steps.length,
      `failureDetected=${case4.failureDetected}, trials=${case4.trialsExecuted}`,
    );

    // Case 5: Error rejection — session containing a step with a bad selector; when removing checkout exposes it,
    // runner returns status "error", removal is rejected, and minimizer continues shrinking the rest.
    const withBadSelector: Session = {
      ...original,
      id: "session-with-bad-selector",
      steps: [
        original.steps[0],
        { id: "noise-h1", type: "click", selector: "h1" },
        ...original.steps.slice(1),
        { id: "bad-sel", type: "click", selector: '[data-testid="does-not-exist"]' },
      ],
      failureMarkerStep: original.steps.length + 1,
    };
    const case5 = await minimizeSession(withBadSelector, { baseUrl });
    const errorTrials = case5.trials.filter((t) => t.status === "error");
    console.log(`\n=== Case 5: Error rejection (${case5.originalStepCount} -> ${case5.minimalStepCount} steps, errorTrials=${errorTrials.length}, ${case5.durationMs}ms)`);
    for (const line of formatTrialLog(errorTrials.slice(0, 5))) console.log(`      ${line}`);
    check(
      "Case 5: error trials rejected and minimizer continues to minimal repro",
      case5.failureDetected &&
        errorTrials.length > 0 &&
        errorTrials.every((t) => t.decision === "reject") &&
        case5.minimalStepCount === 8,
      `minimal=${case5.minimalStepCount}, errorTrials=${errorTrials.length}`,
    );

    // Case 6: Budget behavior — artificially lowered trial cap returns best-so-far with budgetExceeded: true.
    const case6 = await minimizeSession(noisy, { baseUrl, maxTrials: 12 });
    console.log(`\n=== Case 6: Budget cap (maxTrials=12 -> trials=${case6.trialsExecuted}, budgetExceeded=${case6.budgetExceeded}, steps=${case6.originalStepCount}->${case6.minimalStepCount}, reason=${case6.budgetReason})`);
    check(
      "Case 6: lowered trial cap returns best-so-far with budgetExceeded: true",
      case6.budgetExceeded &&
        case6.failureDetected &&
        case6.trialsExecuted === 12 &&
        case6.minimalStepCount < case6.originalStepCount &&
        case6.trials.length === 12,
      `budgetExceeded=${case6.budgetExceeded}, trials=${case6.trialsExecuted}, steps=${case6.minimalStepCount}`,
    );
  } finally {
    demo.close();
  }
}

main()
  .catch((err) => check("script ran without exception", false, err instanceof Error ? err.stack : String(err)))
  .then(() => {
    console.log("");
    for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : `  -> ${c.detail}`}`);
    const ok = checks.length > 0 && checks.every((c) => c.ok);
    console.log(`\nPhase 4: ${ok ? "PASS" : "FAIL"}`);
    process.exit(ok ? 0 : 1);
  });
