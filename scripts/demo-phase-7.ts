import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { buildServer } from "../server/src/app.js";
import { DEMO_FALLBACK_DIFF } from "../server/src/patcher/fallback.js";
import { buildPatchPrompt, readDemoSourceFiles, sha256 } from "../server/src/patcher/prompt.js";
import { Store } from "../server/src/store.js";
import { generateTest, generatedTestRelativePath } from "../server/src/testgen/generator.js";
import type { Session } from "../server/src/types.js";

const checks: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });

async function main() {
  // 1. Build the production React bundle (no Vite dev server in acceptance).
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const build = spawnSync(npmCmd, ["run", "build:web"], { encoding: "utf8", shell: true });
  check("Production web build succeeds (npm run build:web)", build.status === 0, `${build.stdout}${build.stderr}`);
  if (build.status !== 0) return;

  // 2. Seed an in-memory SQLite store with one analyzed session + one unanalyzed session (empty state).
  const noisy: Session = JSON.parse(readFileSync("server/fixtures/checkout-bug-with-noise.session.json", "utf8"));
  const minimal: Session = JSON.parse(readFileSync("server/fixtures/checkout-bug.session.json", "utf8"));

  const analyzedId = "demo-checkout-bug";
  const analyzedSession: Session = { ...noisy, id: analyzedId };
  const minimalForAnalyzed: Session = { ...minimal, id: analyzedId };
  const testCode = generateTest(minimalForAnalyzed);
  const testRelPath = generatedTestRelativePath(analyzedId);

  const store = new Store(":memory:");
  store.saveSession(analyzedSession, analyzedSession.steps.map(() => ""));
  store.saveMinimization(analyzedId, minimalForAnalyzed, {
    originalStepCount: 14,
    minimalStepCount: 8,
    keptIndices: [0, 3, 4, 6, 8, 10, 11, 13],
    trialsExecuted: 34,
    budgetExceeded: false,
    durationMs: 52107,
    trials: [
      { trial: 1, kind: "baseline", removedIndices: [], remainingIndices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], status: "fail", failureDetected: true, stepsExecuted: 14, durationMs: 1363, decision: "baseline-fail", reason: "failure reproduced" },
      { trial: 9, kind: "ddmin", removedIndices: [12], remainingIndices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13], status: "fail", failureDetected: true, stepsExecuted: 13, durationMs: 902, decision: "accept", reason: "failure reproduced" },
      { trial: 19, kind: "ddmin", removedIndices: [9], remainingIndices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 13], status: "fail", failureDetected: true, stepsExecuted: 12, durationMs: 805, decision: "accept", reason: "failure reproduced" },
      { trial: 26, kind: "ddmin", removedIndices: [1], remainingIndices: [0, 3, 4, 6, 8, 10, 11, 13], status: "fail", failureDetected: true, stepsExecuted: 8, durationMs: 574, decision: "accept", reason: "failure reproduced" },
    ],
  });
  store.saveGeneratedTest(analyzedId, testRelPath, testCode);

  const modelLabel = process.env.OPENAI_API_KEY || process.env.LLM_API_KEY
    ? process.env.OPENAI_MODEL ?? "gpt-4o-mini"
    : "deterministic-fallback (no OPENAI_API_KEY set)";

  // Pre-seed the LLM cache so clicking "Rerun pipeline" exercises a real cache-hit sandbox verification.
  const prompt = buildPatchPrompt({
    testCode,
    failureSignature: minimalForAnalyzed.failureSignature,
    sourceFiles: readDemoSourceFiles(process.cwd()),
  });
  store.llmCache().set(analyzedId, sha256(prompt), DEMO_FALLBACK_DIFF, modelLabel);
  store.savePatch({
    id: "seed0001",
    sessionId: analyzedId,
    diff: DEMO_FALLBACK_DIFF,
    cached: true,
    model: modelLabel,
    createdAt: new Date().toISOString(),
    verification: {
      status: "passed",
      beforePatchTestResult: "fail",
      afterPatchTestResult: "pass",
      otherTestsResult: "pass",
      bugToggleConfirmedOn: true,
      attempts: [{ attempt: 1, cached: true, diff: DEMO_FALLBACK_DIFF, guardPassed: true, applyOk: true, afterTestOk: true }],
    },
  });

  // Unanalyzed session for empty-state verification.
  const emptyId = "recorded-only-session";
  store.saveSession({ ...minimal, id: emptyId }, minimal.steps.map(() => ""));

  const api = buildServer(store);
  const port = 3099;
  await api.listen({ port, host: "127.0.0.1" });
  const BASE = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch();

  try {
    // 3. Verify GET / serves text/html from built web/dist.
    const head = await fetch(`${BASE}/`, { method: "GET" });
    const ct = head.headers.get("content-type") ?? "";
    check(`GET / serves built dashboard with content-type text/html (${ct})`, head.status === 200 && ct.includes("text/html"));

    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));

    // 4. Runs list renders both sessions.
    await page.goto(`${BASE}/`);
    await page.getByTestId("runs-table").waitFor({ timeout: 5_000 });
    const analyzedRow = page.getByTestId(`session-row-${analyzedId}`);
    await analyzedRow.waitFor({ timeout: 5_000 });
    check("Runs list displays recorded sessions", (await analyzedRow.count()) === 1);

    // 5. Click session row -> session detail loads with all 5 cards.
    await analyzedRow.click();
    await page.getByTestId("session-detail").waitFor({ timeout: 5_000 });

    const allCards = await Promise.all([
      page.getByTestId("card-summary").isVisible(),
      page.getByTestId("card-original-steps").isVisible(),
      page.getByTestId("card-minimal-repro").isVisible(),
      page.getByTestId("card-generated-test").isVisible(),
      page.getByTestId("card-patch").isVisible(),
    ]);
    check("All 5 cards render on session detail", allCards.every(Boolean), JSON.stringify(allCards));

    // 6. Patch diff & verification badges match Phase 6 output.
    const diffText = await page.getByTestId("patch-diff").innerText();
    const badgesText = await page.getByTestId("verification-badges").innerText();
    check(
      "Patch diff contains the exact Phase 6 fix",
      diffText.includes("const totalText = order.summary ? ` Total: ${money(order.summary.total)}` : \"\";"),
      diffText,
    );
    check(
      "Verification badges show before: FAIL, after: PASS, other tests: PASS, and model",
      badgesText.includes("before: FAIL") &&
        badgesText.includes("after: PASS") &&
        badgesText.includes("other tests: PASS") &&
        badgesText.includes("model:"),
      badgesText,
    );

    // 7. Save full-page screenshot of session detail.
    const shotDir = path.resolve("web/screenshots");
    mkdirSync(shotDir, { recursive: true });
    const shotPath = path.join(shotDir, "session-detail.png");
    await page.screenshot({ path: shotPath, fullPage: true });
    check(`Saved full-page screenshot to web/screenshots/session-detail.png`, true);

    // 8. Click "Rerun pipeline" -> spinner appears -> completes fast from cache (< 60s).
    const rerunStart = Date.now();
    await page.getByTestId("rerun-button").click();
    await page.getByTestId("rerun-spinner").waitFor({ state: "visible", timeout: 5_000 });
    await page.getByTestId("rerun-result").waitFor({ state: "visible", timeout: 60_000 });
    const rerunMs = Date.now() - rerunStart;
    const rerunText = await page.getByTestId("rerun-result").innerText();
    console.log(`\nRerun pipeline output: ${rerunText} (wall time: ${rerunMs}ms)`);
    check(
      `Rerun button showed spinner and completed from cache in ${rerunMs}ms (< 60000ms)`,
      rerunText.includes("passed") && rerunText.includes("cache hit") && rerunMs < 60_000,
      rerunText,
    );

    // 9. Empty state: unanalyzed session renders summary + "Run pipeline" button, no error.
    await page.goto(`${BASE}/#/sessions/${emptyId}`);
    await page.getByTestId("empty-analysis-note").waitFor({ timeout: 5_000 });
    const btnText = await page.getByTestId("rerun-button").innerText();
    const errBoxes = await page.locator(".error-box").count();
    check(
      "Empty state renders session summary + Run pipeline button with no error",
      btnText.includes("Run pipeline") && errBoxes === 0,
      `btn=${btnText}, errorBoxes=${errBoxes}`,
    );
    check("Zero uncaught page errors across dashboard navigation", pageErrors.length === 0, pageErrors.join(" | "));
  } finally {
    await browser.close();
    await api.close();
    store.close();
    rmSync(path.resolve(testRelPath), { force: true });
  }
}

main()
  .catch((err) => check("script ran without exception", false, err instanceof Error ? err.stack : String(err)))
  .then(() => {
    console.log("");
    for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : `  -> ${c.detail}`}`);
    const ok = checks.length > 0 && checks.every((c) => c.ok);
    console.log(`\nPhase 7: ${ok ? "PASS" : "FAIL"}`);
    process.exit(ok ? 0 : 1);
  });
