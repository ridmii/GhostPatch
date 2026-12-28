import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createOpenAICompatibleLlm, type LlmClient } from "../server/src/patcher/llm.js";
import { runPatchWorkflow } from "../server/src/patcher/patcher.js";
import { Store } from "../server/src/store.js";
import type { Session } from "../server/src/types.js";
import { runServerTests } from "./run-server-tests.js";

const checks: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });

const KNOWN_GOOD_DIFF = [
  "--- a/demo-app/public/app.js",
  "+++ b/demo-app/public/app.js",
  "@@ -55,6 +55,7 @@",
  "     if (!res.ok) throw new Error(res.data.error);",
  "     const order = res.data;",
  "     const confirmation = $(\"#confirmation\");",
  "-    confirmation.textContent = `Order ${order.orderId} placed. Total: ${money(order.summary.total)}`;",
  "+    const totalText = order.summary ? ` Total: ${money(order.summary.total)}` : \"\";",
  "+    confirmation.textContent = `Order ${order.orderId} placed.${totalText}`;",
  "     confirmation.classList.remove(\"hidden\");",
  "     renderCart({ lines: [], count: 0 });",
  "",
].join("\n");

// Fixes the crash on 3 items, but breaks small-checkout.spec.ts (which asserts "Total: $15.00").
const REGRESSION_DIFF = [
  "--- a/demo-app/public/app.js",
  "+++ b/demo-app/public/app.js",
  "@@ -55,6 +55,6 @@",
  "     if (!res.ok) throw new Error(res.data.error);",
  "     const order = res.data;",
  "     const confirmation = $(\"#confirmation\");",
  "-    confirmation.textContent = `Order ${order.orderId} placed. Total: ${money(order.summary.total)}`;",
  "+    confirmation.textContent = `Order ${order.orderId} placed.`;",
  "     confirmation.classList.remove(\"hidden\");",
  "     renderCart({ lines: [], count: 0 });",
  "",
].join("\n");

async function isPortListening(port: number): Promise<boolean> {
  try {
    await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(500) });
    return true;
  } catch {
    return false;
  }
}

async function main() {
  // 1. Unit tests (guardrails, before-patch-must-fail, retry path, cache, LLM client).
  const unit = runServerTests();
  const pass = /ℹ pass (\d+)/.exec(unit.output)?.[1] ?? "?";
  const fail = /ℹ fail (\d+)/.exec(unit.output)?.[1] ?? "?";
  console.log(unit.output.split("\n").filter((l) => /^\s*(✔|✖|ℹ (tests|pass|fail))/.test(l)).join("\n"));
  check(`Unit tests (sanity check, before-fail halt, retry, cache, LLM) (pass=${pass}, fail=${fail})`, unit.ok, unit.output.slice(-2000));

  const fixture: Session = JSON.parse(readFileSync("server/fixtures/checkout-bug.session.json", "utf8"));
  const hasLiveKey = Boolean(process.env.OPENAI_API_KEY || process.env.LLM_API_KEY);
  const llm: LlmClient = hasLiveKey
    ? createOpenAICompatibleLlm()
    : {
        model: "deterministic-fallback (no OPENAI_API_KEY set)",
        async proposeDiff() {
          return KNOWN_GOOD_DIFF;
        },
      };

  console.log(
    hasLiveKey
      ? `\nLive LLM mode: using ${llm.model}`
      : "\nNOTE: OPENAI_API_KEY / LLM_API_KEY is not set; exercising full real sandbox verification with deterministic fallback diff.",
  );

  const store = new Store(":memory:");
  try {
    // 2. Happy path: full 10-step real sandbox verification on port 3101.
    const record = await runPatchWorkflow(fixture, {
      sandboxPort: 3101,
      llm,
      cache: store.llmCache(),
    });

    console.log("\n=== Happy path diff (verbatim) ===");
    console.log(record.diff.trimEnd());
    console.log("=== End diff ===");

    console.log("\n=== Sandbox git diff (appliedDiff) ===");
    console.log((record.verification.appliedDiff ?? "").trimEnd());
    console.log("=== End sandbox git diff ===");

    const summaryShape = {
      id: record.id,
      sessionId: record.sessionId,
      cached: record.cached,
      model: record.model,
      verification: {
        status: record.verification.status,
        beforePatchTestResult: record.verification.beforePatchTestResult,
        afterPatchTestResult: record.verification.afterPatchTestResult,
        otherTestsResult: record.verification.otherTestsResult,
        bugToggleConfirmedOn: record.verification.bugToggleConfirmedOn,
        attemptCount: record.verification.attempts.length,
        errorMessage: record.verification.errorMessage,
      },
    };
    console.log(`\n=== Verification object shape ===\n${JSON.stringify(summaryShape, null, 2)}`);

    check(
      "Happy path: status=passed, before=fail, after=pass, otherTests=pass, bugToggleConfirmedOn=true",
      record.verification.status === "passed" &&
        record.verification.beforePatchTestResult === "fail" &&
        record.verification.afterPatchTestResult === "pass" &&
        record.verification.otherTestsResult === "pass" &&
        record.verification.bugToggleConfirmedOn === true,
      JSON.stringify(summaryShape),
    );

    const appliedLines = (record.verification.appliedDiff ?? "")
      .split("\n")
      .filter((l) => (l.startsWith("+") && !l.startsWith("+++")) || (l.startsWith("-") && !l.startsWith("---")));
    const hasWhitespaceOnlyNoise = appliedLines.some((l) => l.slice(1).trim() === "");
    check(
      `Applied sandbox diff is minimal (${appliedLines.length} changed lines, no whitespace-only noise)`,
      appliedLines.length > 0 && appliedLines.length <= 15 && !hasWhitespaceOnlyNoise,
      record.verification.appliedDiff,
    );

    // 3. Cache hit check: rerun hits SQLite cache deterministically.
    const rerun = await runPatchWorkflow(fixture, {
      sandboxPort: 3101,
      llm: {
        model: "should-not-be-called",
        async proposeDiff() {
          throw new Error("LLM should not be called on cache hit");
        },
      },
      cache: store.llmCache(),
    });
    check("Rerun hits SQLite LLM cache and passes", rerun.cached === true && rerun.verification.status === "passed");

    // 4. Regressions surfaced: patch fixes 3-item crash but breaks small-checkout.spec.ts.
    const regRecord = await runPatchWorkflow(fixture, {
      sandboxPort: 3101,
      llm: {
        model: "regression-test",
        async proposeDiff() {
          return REGRESSION_DIFF;
        },
      },
    });
    console.log(
      `\n=== Regression check === status=${regRecord.verification.status} before=${regRecord.verification.beforePatchTestResult} after=${regRecord.verification.afterPatchTestResult} other=${regRecord.verification.otherTestsResult}`,
    );
    check(
      "Regressions surfaced: status=regression, otherTestsResult=fail",
      regRecord.verification.status === "regression" &&
        regRecord.verification.beforePatchTestResult === "fail" &&
        regRecord.verification.afterPatchTestResult === "pass" &&
        regRecord.verification.otherTestsResult === "fail",
      JSON.stringify(regRecord.verification),
    );

    // 5. Cleanup: sandboxes/ is empty and nothing is listening on port 3101.
    const sandboxesDir = path.resolve("sandboxes");
    const leftovers = existsSync(sandboxesDir) ? readdirSync(sandboxesDir) : [];
    const stillListening = await isPortListening(3101);
    check("Cleanup: sandboxes/ is empty", leftovers.length === 0, `leftovers: ${leftovers.join(", ")}`);
    check("Cleanup: no orphan server listening on port 3101", !stillListening);

    // 6. No live-app mutation: git status demo-app/ is clean.
    const gitStatus = spawnSync("git", ["status", "--porcelain", "demo-app/"], { encoding: "utf8" });
    check("No live-app mutation: git status demo-app/ is clean", gitStatus.stdout.trim() === "", gitStatus.stdout);
  } finally {
    store.close();
  }
}

main()
  .catch((err) => check("script ran without exception", false, err instanceof Error ? err.stack : String(err)))
  .then(() => {
    console.log("");
    for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : `  -> ${c.detail}`}`);
    const ok = checks.length > 0 && checks.every((c) => c.ok);
    console.log(`\nPhase 6: ${ok ? "PASS" : "FAIL"}`);
    process.exit(ok ? 0 : 1);
  });
