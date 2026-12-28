import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { Session } from "../types.js";
import { generateTest, sanitizeSessionId } from "../testgen/generator.js";
import { stripMarkdownFences, validatePatchDiff } from "./guard.js";
import { createOpenAICompatibleLlm, type LlmClient } from "./llm.js";
import { buildPatchPrompt, readDemoSourceFiles, sha256, type SourceFile } from "./prompt.js";
import {
  applyDiffInSandbox,
  createSandbox,
  removeSandbox,
  resetSandboxFiles,
  runSandboxPlaywright,
  setSandboxBugToggle,
  startSandboxServer,
  type CommandRun,
  type SandboxServer,
} from "./sandbox.js";

export type VerificationStatus =
  | "passed"
  | "before-test-did-not-fail"
  | "diff-rejected"
  | "diff-apply-failed"
  | "patch-failed"
  | "regression"
  | "error";

export interface PatchAttemptLog {
  attempt: number;
  cached: boolean;
  diff: string;
  guardPassed: boolean;
  guardReason?: string;
  applyOk?: boolean;
  applyError?: string;
  afterTestOk?: boolean;
  afterTestOutput?: string;
}

export interface PatchVerification {
  status: VerificationStatus;
  beforePatchTestResult: "fail" | "pass" | "error";
  afterPatchTestResult: "pass" | "fail" | "not-run";
  otherTestsResult: "pass" | "fail" | "not-run";
  bugToggleConfirmedOn: boolean;
  attempts: PatchAttemptLog[];
  appliedDiff?: string;
  beforeTestOutput?: string;
  otherTestsOutput?: string;
  sandboxDir?: string;
  errorMessage?: string;
}

export interface PatchRecord {
  id: string;
  sessionId: string;
  diff: string;
  cached: boolean;
  model: string;
  verification: PatchVerification;
  createdAt: string;
}

export interface LlmCache {
  get(sessionId: string, promptHash: string): { diff: string; model: string } | undefined;
  set(sessionId: string, promptHash: string, diff: string, model: string): void;
}

export interface SandboxHarness {
  createSandbox(repoRoot: string, patchId: string): string;
  writeTest(sandboxDir: string, specName: string, testCode: string): void;
  startServer(sandboxDir: string, port: number, repoRoot: string): Promise<SandboxServer>;
  setBugToggle(baseUrl: string, on: boolean): Promise<boolean>;
  runTest(sandboxDir: string, repoRoot: string, baseUrl: string, specFiles: string[]): Promise<CommandRun>;
  applyDiff(sandboxDir: string, diff: string): { ok: boolean; error?: string; appliedDiff?: string };
  resetFiles(sandboxDir: string): void;
  removeSandbox(sandboxDir: string): Promise<void>;
}

export interface PatchWorkflowOptions {
  repoRoot?: string;
  sandboxPort?: number;
  testCode?: string;
  sourceFiles?: SourceFile[];
  failureDescription?: string;
  llm?: LlmClient;
  cache?: LlmCache;
  bypassCache?: boolean;
  keepSandboxOnFailure?: boolean;
  harness?: SandboxHarness;
}

const EXISTING_TESTS = ["login.spec.ts", "small-checkout.spec.ts"];

const defaultHarness: SandboxHarness = {
  createSandbox,
  writeTest: (sandboxDir, specName, testCode) => {
    writeFileSync(path.join(sandboxDir, "tests", specName), testCode, "utf8");
  },
  startServer: startSandboxServer,
  setBugToggle: setSandboxBugToggle,
  runTest: runSandboxPlaywright,
  applyDiff: applyDiffInSandbox,
  resetFiles: resetSandboxFiles,
  removeSandbox,
};

/**
 * Full 10-step sandbox patch proposal + verification flow:
 * 1. Copy demo-app -> sandboxes/patch-<id>/
 * 2. Start sandbox server on port 3101 (poll GET / up to 5s)
 * 3. Call POST /__toggle-bug?set=on explicitly
 * 4. Run generated test -> MUST FAIL (halt loudly if it passes)
 * 5. Propose diff (cache -> LLM), validate guardrails, git apply --check + git apply
 * 6. Restart sandbox server
 * 7. Call POST /__toggle-bug?set=on again explicitly
 * 8. Run generated test -> expect PASS (retry LLM once on failure)
 * 9. Run existing tests (login.spec.ts, small-checkout.spec.ts) -> expect PASS (surface regression if fail)
 * 10. Stop server and remove sandbox
 */
export async function runPatchWorkflow(session: Session, opts: PatchWorkflowOptions = {}): Promise<PatchRecord> {
  const patchId = randomUUID().slice(0, 8);
  const repoRoot = opts.repoRoot ?? process.cwd();
  const port = opts.sandboxPort ?? 3101;
  const llm = opts.llm ?? createOpenAICompatibleLlm();
  const harness = opts.harness ?? defaultHarness;
  const testCode = opts.testCode ?? generateTest(session);
  const sourceFiles = opts.sourceFiles ?? readDemoSourceFiles(repoRoot);
  const specName = `ghostpatch-${sanitizeSessionId(session.id)}.spec.ts`;

  const attempts: PatchAttemptLog[] = [];
  let sandboxDir: string | undefined;
  let server: SandboxServer | undefined;
  let lastDiff = "";
  let lastCached = false;
  let lastModel = llm.model;
  let keepSandbox = false;

  const makeRecord = (verification: PatchVerification): PatchRecord => ({
    id: patchId,
    sessionId: session.id,
    diff: lastDiff,
    cached: lastCached,
    model: lastModel,
    verification,
    createdAt: new Date().toISOString(),
  });

  try {
    // Step 1: Copy demo-app into isolated sandbox and place the generated spec inside it.
    sandboxDir = harness.createSandbox(repoRoot, patchId);
    harness.writeTest(sandboxDir, specName, testCode);

    // Step 2 & 3: Start sandbox server on port 3101 and explicitly toggle bug ON.
    server = await harness.startServer(sandboxDir, port, repoRoot);
    const bugOnBefore = await harness.setBugToggle(server.baseUrl, true);
    if (!bugOnBefore) {
      throw new Error("Sandbox /__toggle-bug?set=on did not enable the bug");
    }

    // Step 4: Before-patch test MUST fail. If it passes, halt loudly — verification is meaningless.
    const beforeRun = await harness.runTest(sandboxDir, repoRoot, server.baseUrl, [specName]);
    if (beforeRun.ok) {
      keepSandbox = Boolean(opts.keepSandboxOnFailure);
      return makeRecord({
        status: "before-test-did-not-fail",
        beforePatchTestResult: "pass",
        afterPatchTestResult: "not-run",
        otherTestsResult: "not-run",
        bugToggleConfirmedOn: true,
        attempts,
        beforeTestOutput: beforeRun.output,
        sandboxDir: keepSandbox ? sandboxDir : undefined,
        errorMessage:
          "Before-patch test passed against the unpatched sandbox with bug ON. Halting — test does not reproduce the bug.",
      });
    }

    // Steps 5–8: Propose diff, validate, apply, restart, toggle ON, run generated test. At most 1 retry (2 total attempts).
    let retryFeedback: string | undefined;
    let finalFailureStatus: VerificationStatus = "patch-failed";
    let finalErrorMessage: string | undefined;
    let appliedDiff: string | undefined;
    let afterPassed = false;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const prompt = buildPatchPrompt({
        testCode,
        failureSignature: session.failureSignature,
        sourceFiles,
        failureDescription: opts.failureDescription,
        retryFeedback,
      });
      const promptHash = sha256(prompt);

      let rawDiff: string;
      let cached = false;
      const hit = !opts.bypassCache ? opts.cache?.get(session.id, promptHash) : undefined;
      if (hit) {
        rawDiff = hit.diff;
        lastModel = hit.model;
        cached = true;
      } else {
        rawDiff = await llm.proposeDiff(prompt);
        lastModel = llm.model;
        opts.cache?.set(session.id, promptHash, rawDiff, llm.model);
      }

      const diff = stripMarkdownFences(rawDiff);
      lastDiff = diff;
      lastCached = cached;

      const attemptLog: PatchAttemptLog = { attempt, cached, diff, guardPassed: false };
      attempts.push(attemptLog);

      // Guardrail sanity check (reject toggle / server-branch cheats).
      const guard = validatePatchDiff(diff);
      if (!guard.ok) {
        attemptLog.guardPassed = false;
        attemptLog.guardReason = guard.reason;
        finalFailureStatus = "diff-rejected";
        finalErrorMessage = guard.reason;
        retryFeedback = `Previous diff was rejected:\n${guard.reason}\n\nPrevious diff:\n${diff}`;
        continue;
      }
      attemptLog.guardPassed = true;

      // Step 5: git apply --check + git apply inside sandbox.
      if (attempt > 1) harness.resetFiles(sandboxDir);
      const applied = harness.applyDiff(sandboxDir, diff);
      attemptLog.applyOk = applied.ok;
      if (!applied.ok) {
        attemptLog.applyError = applied.error;
        finalFailureStatus = "diff-apply-failed";
        finalErrorMessage = `git apply failed: ${applied.error}`;
        retryFeedback = `Previous diff failed to apply with git apply:\n${applied.error}\n\nPrevious diff:\n${diff}`;
        continue;
      }
      appliedDiff = applied.appliedDiff;

      // Step 6 & 7: Restart sandbox server and explicitly re-enable bug toggle ON.
      await server.stop();
      server = await harness.startServer(sandboxDir, port, repoRoot);
      const bugOnAfter = await harness.setBugToggle(server.baseUrl, true);
      if (!bugOnAfter) {
        throw new Error("Sandbox /__toggle-bug?set=on failed after restart");
      }

      // Step 8: Run the generated test after patch -> expect PASS.
      const afterRun = await harness.runTest(sandboxDir, repoRoot, server.baseUrl, [specName]);
      attemptLog.afterTestOk = afterRun.ok;
      attemptLog.afterTestOutput = afterRun.output;
      if (afterRun.ok) {
        afterPassed = true;
        break;
      }

      finalFailureStatus = "patch-failed";
      finalErrorMessage = "Generated test still failed after applying patch";
      retryFeedback = `Previous diff applied cleanly, but the generated test still failed:\n${afterRun.output.slice(-2000)}\n\nPrevious diff:\n${diff}`;
    }

    if (!afterPassed) {
      keepSandbox = Boolean(opts.keepSandboxOnFailure);
      return makeRecord({
        status: finalFailureStatus,
        beforePatchTestResult: "fail",
        afterPatchTestResult: attempts.some((a) => a.afterTestOk !== undefined) ? "fail" : "not-run",
        otherTestsResult: "not-run",
        bugToggleConfirmedOn: true,
        attempts,
        appliedDiff,
        beforeTestOutput: beforeRun.output,
        sandboxDir: keepSandbox ? sandboxDir : undefined,
        errorMessage: finalErrorMessage,
      });
    }

    // Step 9: Run existing demo-app tests (login.spec.ts, small-checkout.spec.ts) -> expect PASS.
    const otherRun = await harness.runTest(sandboxDir, repoRoot, server.baseUrl, EXISTING_TESTS);
    if (!otherRun.ok) {
      keepSandbox = Boolean(opts.keepSandboxOnFailure);
      return makeRecord({
        status: "regression",
        beforePatchTestResult: "fail",
        afterPatchTestResult: "pass",
        otherTestsResult: "fail",
        bugToggleConfirmedOn: true,
        attempts,
        appliedDiff,
        beforeTestOutput: beforeRun.output,
        otherTestsOutput: otherRun.output,
        sandboxDir: keepSandbox ? sandboxDir : undefined,
        errorMessage: "Existing demo-app tests failed after applying patch (regression)",
      });
    }

    return makeRecord({
      status: "passed",
      beforePatchTestResult: "fail",
      afterPatchTestResult: "pass",
      otherTestsResult: "pass",
      bugToggleConfirmedOn: true,
      attempts,
      appliedDiff,
      beforeTestOutput: beforeRun.output,
      otherTestsOutput: otherRun.output,
    });
  } catch (err) {
    keepSandbox = Boolean(opts.keepSandboxOnFailure);
    const message = err instanceof Error ? err.message : String(err);
    return makeRecord({
      status: "error",
      beforePatchTestResult: "error",
      afterPatchTestResult: "not-run",
      otherTestsResult: "not-run",
      bugToggleConfirmedOn: false,
      attempts,
      sandboxDir: keepSandbox ? sandboxDir : undefined,
      errorMessage: message,
    });
  } finally {
    // Step 10: Always kill sandbox server BEFORE removing the sandbox directory.
    if (server) await server.stop().catch(() => undefined);
    if (sandboxDir && !keepSandbox) await harness.removeSandbox(sandboxDir).catch(() => undefined);
  }
}
