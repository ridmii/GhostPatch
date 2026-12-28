import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import { formatTrialLog, minimizeSession } from "./minimizer/minimizer.js";
import { createFallbackLlm, DEMO_FALLBACK_DIFF } from "./patcher/fallback.js";
import { createOpenAICompatibleLlm } from "./patcher/llm.js";
import { runPatchWorkflow } from "./patcher/patcher.js";
import { buildPatchPrompt, readDemoSourceFiles, sha256 } from "./patcher/prompt.js";
import { formatLog, runSession } from "./runner/runner.js";
import { Store, type Run } from "./store.js";
import { generateTest, generatedTestRelativePath } from "./testgen/generator.js";
import type { Session } from "./types.js";
import { asSession, validateUpload } from "./validate.js";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
};

function selectLlm() {
  if (process.env.OPENAI_API_KEY || process.env.LLM_API_KEY) {
    return createOpenAICompatibleLlm();
  }
  return createFallbackLlm();
}

export interface ServerOptions {
  repoRoot?: string;
  webDistDir?: string;
}

export function buildServer(store: Store, opts: ServerOptions = {}) {
  const repoRoot = opts.repoRoot ?? process.cwd();
  const webDistDir = opts.webDistDir ?? path.resolve(repoRoot, "web", "dist");
  const app = Fastify({ bodyLimit: 50 * 1024 * 1024 });

  // Serve built React dashboard at / (never Vite dev server).
  const sendStaticFile = (relPath: string, reply: import("fastify").FastifyReply) => {
    const safe = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
    const abs = path.resolve(webDistDir, safe);
    if (!abs.startsWith(webDistDir) || !existsSync(abs)) {
      return reply.code(404).send({ error: "Dashboard asset not found. Run `npm run build:web` first." });
    }
    const ext = path.extname(abs).toLowerCase();
    return reply.type(CONTENT_TYPES[ext] ?? "application/octet-stream").send(readFileSync(abs));
  };

  app.get("/", async (_req, reply) => sendStaticFile("index.html", reply));
  app.get<{ Params: { "*": string } }>("/assets/*", async (req, reply) => sendStaticFile(`assets/${req.params["*"]}`, reply));

  // The demo app holds one global state, so replays must never overlap.
  let replayLock: Promise<unknown> = Promise.resolve();

  app.post("/sessions", async (req, reply) => {
    const errors = validateUpload(req.body);
    if (errors.length > 0) return reply.code(400).send({ error: "Invalid session upload", details: errors });
    const session = asSession(req.body);
    const { snapshots } = req.body as { snapshots: string[] };
    if (store.getSession(session.id)) return reply.code(409).send({ error: `Session ${session.id} already exists` });
    store.saveSession(session, snapshots);
    return reply.code(201).send({ id: session.id });
  });

  app.get("/sessions", async () => store.listSessions());

  app.get<{ Params: { id: string } }>("/sessions/:id", async (req, reply) => {
    const session = store.getSession(req.params.id);
    if (!session) return reply.code(404).send({ error: "Session not found" });
    const minimization = store.getMinimization(session.id);
    const generatedTest = store.getGeneratedTest(session.id);
    const patch = store.getLatestPatch(session.id);
    return {
      session,
      runs: store.listRuns(session.id),
      ...(minimization ? { minimization } : {}),
      ...(generatedTest ? { generatedTest } : {}),
      ...(patch ? { patch } : {}),
    };
  });

  app.get<{ Params: { id: string; index: string } }>("/sessions/:id/snapshots/:index", async (req, reply) => {
    const html = store.getSnapshot(req.params.id, Number(req.params.index));
    if (html === undefined) return reply.code(404).send({ error: "Snapshot not found" });
    return reply.type("text/html").send(html);
  });

  app.post<{ Params: { id: string }; Body: { baseUrl?: string } | undefined }>("/sessions/:id/replay", async (req, reply) => {
    const session = store.getSession(req.params.id);
    if (!session) return reply.code(404).send({ error: "Session not found" });
    const baseUrl = req.body?.baseUrl ?? process.env.DEMO_APP_URL ?? session.appUrl;

    const job = replayLock.then(async (): Promise<Run> => {
      const base = { id: randomUUID(), sessionId: session.id, kind: "replay" as const, createdAt: new Date().toISOString() };
      try {
        const r = await runSession(session, { baseUrl });
        return {
          ...base,
          status: r.status,
          stepsExecuted: r.stepsExecuted,
          failureDetected: r.failureDetected,
          durationMs: r.durationMs,
          log: formatLog(r),
          failureReason: r.failureReason,
          errorMessage: r.errorMessage,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ...base, status: "error", stepsExecuted: 0, failureDetected: false, durationMs: 0, log: [message], errorMessage: message };
      }
    });
    replayLock = job.catch(() => undefined);
    const run = await job;
    store.saveRun(run);
    return reply.code(run.status === "error" && run.stepsExecuted === 0 ? 502 : 200).send(run);
  });

  app.post<{ Params: { id: string }; Body: { baseUrl?: string; maxTrials?: number; maxDurationMs?: number } | undefined }>(
    "/sessions/:id/minimize",
    async (req, reply) => {
      const session = store.getSession(req.params.id);
      if (!session) return reply.code(404).send({ error: "Session not found" });
      const baseUrl = req.body?.baseUrl ?? process.env.DEMO_APP_URL ?? session.appUrl;

      const job = replayLock.then(async () => {
        store.updateSessionStatus(session.id, "shrinking");
        return minimizeSession(session, {
          baseUrl,
          maxTrials: req.body?.maxTrials,
          maxDurationMs: req.body?.maxDurationMs,
        });
      });
      replayLock = job.catch(() => undefined);

      try {
        const result = await job;
        const run: Run = {
          id: randomUUID(),
          sessionId: session.id,
          kind: "minimized",
          status: result.lastReplay.status,
          stepsExecuted: result.lastReplay.stepsExecuted,
          failureDetected: result.failureDetected,
          durationMs: result.durationMs,
          log: [...formatTrialLog(result.trials), "--- final replay ---", ...formatLog(result.lastReplay)],
          failureReason: result.lastReplay.failureReason,
          errorMessage: result.budgetReason ?? result.lastReplay.errorMessage,
          createdAt: new Date().toISOString(),
        };
        store.saveRun(run);
        if (result.failureDetected) {
          store.saveMinimization(session.id, result.minimalSession, {
            originalStepCount: result.originalStepCount,
            minimalStepCount: result.minimalStepCount,
            keptIndices: result.keptIndices,
            trialsExecuted: result.trialsExecuted,
            budgetExceeded: result.budgetExceeded,
            budgetReason: result.budgetReason,
            durationMs: result.durationMs,
            trials: result.trials,
          });
        } else {
          store.updateSessionStatus(session.id, "recorded");
        }
        return reply.code(200).send(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        store.updateSessionStatus(session.id, "recorded");
        store.saveRun({
          id: randomUUID(),
          sessionId: session.id,
          kind: "minimized",
          status: "error",
          stepsExecuted: 0,
          failureDetected: false,
          durationMs: 0,
          log: [message],
          errorMessage: message,
          createdAt: new Date().toISOString(),
        });
        return reply.code(502).send({ error: message });
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { repoRoot?: string } | undefined }>(
    "/sessions/:id/generate-test",
    async (req, reply) => {
      const session = store.getSession(req.params.id);
      if (!session) return reply.code(404).send({ error: "Session not found" });
      const target = store.getMinimization(session.id)?.minimalSession ?? session;
      const testCode = generateTest(target);
      const relPath = generatedTestRelativePath(session.id);
      const repoRoot = req.body?.repoRoot ?? process.cwd();
      const absPath = path.resolve(repoRoot, relPath);
      mkdirSync(path.dirname(absPath), { recursive: true });
      writeFileSync(absPath, testCode, "utf8");
      store.saveGeneratedTest(session.id, relPath, testCode);
      return reply.code(200).send({ filePath: relPath, testCode });
    },
  );

  app.post<{
    Params: { id: string };
    Body: { sandboxPort?: number; bypassCache?: boolean; keepSandboxOnFailure?: boolean; repoRoot?: string } | undefined;
  }>("/sessions/:id/patch", async (req, reply) => {
    const session = store.getSession(req.params.id);
    if (!session) return reply.code(404).send({ error: "Session not found" });
    const target = store.getMinimization(session.id)?.minimalSession ?? session;
    const generated = store.getGeneratedTest(session.id);

    const job = replayLock.then(async () => {
      const started = Date.now();
      const patch = await runPatchWorkflow(target, {
        repoRoot: req.body?.repoRoot ?? repoRoot,
        sandboxPort: req.body?.sandboxPort,
        testCode: generated?.testCode,
        llm: selectLlm(),
        cache: store.llmCache(),
        bypassCache: req.body?.bypassCache,
        keepSandboxOnFailure: req.body?.keepSandboxOnFailure,
      });
      const durationMs = Date.now() - started;
      store.savePatch(patch);
      store.saveRun({
        id: randomUUID(),
        sessionId: session.id,
        kind: "patch-verify",
        status: patch.verification.status === "passed" ? "pass" : patch.verification.status === "error" ? "error" : "fail",
        stepsExecuted: target.steps.length,
        failureDetected: patch.verification.beforePatchTestResult === "fail",
        durationMs,
        log: [
          `patch=${patch.id} model=${patch.model} cached=${patch.cached}`,
          `status=${patch.verification.status} before=${patch.verification.beforePatchTestResult} after=${patch.verification.afterPatchTestResult} other=${patch.verification.otherTestsResult}`,
          ...(patch.verification.errorMessage ? [`error: ${patch.verification.errorMessage}`] : []),
        ],
        errorMessage: patch.verification.errorMessage,
        createdAt: new Date().toISOString(),
      });
      return patch;
    });
    replayLock = job.catch(() => undefined);
    const patch = await job;
    return reply.code(patch.verification.status === "error" ? 502 : 200).send(patch);
  });

  // Full pipeline rerun: minimize (or verify cached minimal repro) -> generate test -> patch (using SQLite LLM cache).
  app.post<{
    Params: { id: string };
    Body: { baseUrl?: string; forceMinimize?: boolean; sandboxPort?: number } | undefined;
  }>("/sessions/:id/rerun", async (req, reply) => {
    const session = store.getSession(req.params.id);
    if (!session) return reply.code(404).send({ error: "Session not found" });

    const baseUrl = req.body?.baseUrl ?? process.env.DEMO_APP_URL ?? session.appUrl;
    const job = replayLock.then(async () => {
      const started = Date.now();
      let existingMin = store.getMinimization(session.id);

      // Step 1: Minimize if not yet minimized (or if forceMinimize requested), capped at 45s so total stays < 60s.
      if (!existingMin || req.body?.forceMinimize) {
        store.updateSessionStatus(session.id, "shrinking");
        const minRes = await minimizeSession(session, { baseUrl, maxDurationMs: 45_000 });
        store.saveRun({
          id: randomUUID(),
          sessionId: session.id,
          kind: "minimized",
          status: minRes.lastReplay.status,
          stepsExecuted: minRes.lastReplay.stepsExecuted,
          failureDetected: minRes.failureDetected,
          durationMs: minRes.durationMs,
          log: [...formatTrialLog(minRes.trials), "--- final replay ---", ...formatLog(minRes.lastReplay)],
          failureReason: minRes.lastReplay.failureReason,
          errorMessage: minRes.budgetReason ?? minRes.lastReplay.errorMessage,
          createdAt: new Date().toISOString(),
        });
        if (minRes.failureDetected) {
          store.saveMinimization(session.id, minRes.minimalSession, {
            originalStepCount: minRes.originalStepCount,
            minimalStepCount: minRes.minimalStepCount,
            keptIndices: minRes.keptIndices,
            trialsExecuted: minRes.trialsExecuted,
            budgetExceeded: minRes.budgetExceeded,
            budgetReason: minRes.budgetReason,
            durationMs: minRes.durationMs,
            trials: minRes.trials,
          });
          existingMin = store.getMinimization(session.id);
        }
      }

      const target = existingMin?.minimalSession ?? session;

      // Step 2: Generate Playwright test file.
      const testCode = generateTest(target);
      const relPath = generatedTestRelativePath(session.id);
      const absPath = path.resolve(repoRoot, relPath);
      mkdirSync(path.dirname(absPath), { recursive: true });
      writeFileSync(absPath, testCode, "utf8");
      store.saveGeneratedTest(session.id, relPath, testCode);

      // Step 3: Propose/retrieve cached patch and verify in fresh sandbox.
      const patch = await runPatchWorkflow(target, {
        repoRoot,
        sandboxPort: req.body?.sandboxPort,
        testCode,
        llm: selectLlm(),
        cache: store.llmCache(),
      });
      store.savePatch(patch);
      store.saveRun({
        id: randomUUID(),
        sessionId: session.id,
        kind: "patch-verify",
        status: patch.verification.status === "passed" ? "pass" : patch.verification.status === "error" ? "error" : "fail",
        stepsExecuted: target.steps.length,
        failureDetected: patch.verification.beforePatchTestResult === "fail",
        durationMs: Date.now() - started,
        log: [
          `rerun durationMs=${Date.now() - started} patch=${patch.id} model=${patch.model} cached=${patch.cached}`,
          `status=${patch.verification.status} before=${patch.verification.beforePatchTestResult} after=${patch.verification.afterPatchTestResult} other=${patch.verification.otherTestsResult}`,
          ...(patch.verification.errorMessage ? [`error: ${patch.verification.errorMessage}`] : []),
        ],
        errorMessage: patch.verification.errorMessage,
        createdAt: new Date().toISOString(),
      });

      return {
        sessionId: session.id,
        durationMs: Date.now() - started,
        minimization: store.getMinimization(session.id),
        generatedTest: { filePath: relPath, testCode },
        patch,
      };
    });
    replayLock = job.catch(() => undefined);
    try {
      const result = await job;
      return reply.code(200).send(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply.code(502).send({ error: message });
    }
  });

  // Idempotent demo seed: fixed session ID "demo-checkout-bug" with pre-computed minimization, test, patch, and cache (< 2s).
  app.post<{ Body: { baseUrl?: string } | undefined }>("/demo/seed", async (req, reply) => {
    const demoId = "demo-checkout-bug";
    const appUrl = req.body?.baseUrl ?? process.env.DEMO_APP_URL ?? "http://localhost:3100";
    const noisy = JSON.parse(
      readFileSync(path.resolve(repoRoot, "server/fixtures/checkout-bug-with-noise.session.json"), "utf8"),
    ) as Session;
    const minimalBase = JSON.parse(
      readFileSync(path.resolve(repoRoot, "server/fixtures/checkout-bug.session.json"), "utf8"),
    ) as Session;

    const fixedTimestamp = "2026-12-28T00:00:00.000Z";
    const session: Session = { ...noisy, id: demoId, appUrl, createdAt: fixedTimestamp };
    const minimalSession: Session = { ...minimalBase, id: demoId, appUrl, createdAt: fixedTimestamp };
    const testCode = generateTest(minimalSession);
    const relPath = generatedTestRelativePath(demoId);
    const model = selectLlm().model;

    const prompt = buildPatchPrompt({
      testCode,
      failureSignature: minimalSession.failureSignature,
      sourceFiles: readDemoSourceFiles(repoRoot),
    });
    const promptHash = sha256(prompt);
    const cachedHit = store.llmCache().get(demoId, promptHash);
    const diff = cachedHit?.diff ?? DEMO_FALLBACK_DIFF;
    const effectiveModel = cachedHit?.model ?? model;

    store.deleteSession(demoId);
    store.saveSession(session, session.steps.map(() => ""));
    store.saveMinimization(demoId, minimalSession, {
      originalStepCount: 14,
      minimalStepCount: 8,
      keptIndices: [0, 3, 4, 6, 8, 10, 11, 13],
      trialsExecuted: 34,
      budgetExceeded: false,
      durationMs: 52107,
      trials: [
        { trial: 1, kind: "baseline", removedIndices: [], remainingIndices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], status: "fail", failureDetected: true, stepsExecuted: 14, durationMs: 1363, decision: "baseline-fail", reason: "failure reproduced" },
        { trial: 2, kind: "ddmin", removedIndices: [7, 8, 9, 10, 11, 12, 13], remainingIndices: [0, 1, 2, 3, 4, 5, 6], status: "pass", failureDetected: false, stepsExecuted: 7, durationMs: 2108, decision: "reject", reason: "failure not reproduced" },
        { trial: 3, kind: "ddmin", removedIndices: [0, 1, 2, 3, 4, 5, 6], remainingIndices: [7, 8, 9, 10, 11, 12, 13], status: "error", failureDetected: false, stepsExecuted: 1, durationMs: 1170, decision: "reject", reason: "error rejected: locator.click timeout" },
        { trial: 9, kind: "ddmin", removedIndices: [12], remainingIndices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13], status: "fail", failureDetected: true, stepsExecuted: 13, durationMs: 902, decision: "accept", reason: "failure reproduced" },
        { trial: 19, kind: "ddmin", removedIndices: [9], remainingIndices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 13], status: "fail", failureDetected: true, stepsExecuted: 12, durationMs: 805, decision: "accept", reason: "failure reproduced" },
        { trial: 20, kind: "ddmin", removedIndices: [7], remainingIndices: [0, 1, 2, 3, 4, 5, 6, 8, 10, 11, 13], status: "fail", failureDetected: true, stepsExecuted: 11, durationMs: 811, decision: "accept", reason: "failure reproduced" },
        { trial: 22, kind: "ddmin", removedIndices: [5], remainingIndices: [0, 1, 2, 3, 4, 6, 8, 10, 11, 13], status: "fail", failureDetected: true, stepsExecuted: 10, durationMs: 670, decision: "accept", reason: "failure reproduced" },
        { trial: 25, kind: "ddmin", removedIndices: [2], remainingIndices: [0, 1, 3, 4, 6, 8, 10, 11, 13], status: "fail", failureDetected: true, stepsExecuted: 9, durationMs: 679, decision: "accept", reason: "failure reproduced" },
        { trial: 26, kind: "ddmin", removedIndices: [1], remainingIndices: [0, 3, 4, 6, 8, 10, 11, 13], status: "fail", failureDetected: true, stepsExecuted: 8, durationMs: 574, decision: "accept", reason: "failure reproduced" },
      ],
    });
    store.saveGeneratedTest(demoId, relPath, testCode);
    store.llmCache().set(demoId, promptHash, diff, effectiveModel);
    store.savePatch({
      id: "demo-patch",
      sessionId: demoId,
      diff,
      cached: true,
      model: effectiveModel,
      createdAt: fixedTimestamp,
      verification: {
        status: "passed",
        beforePatchTestResult: "fail",
        afterPatchTestResult: "pass",
        otherTestsResult: "pass",
        bugToggleConfirmedOn: true,
        attempts: [{ attempt: 1, cached: true, diff, guardPassed: true, applyOk: true, afterTestOk: true }],
      },
    });

    return reply.code(200).send({
      id: demoId,
      url: `/#/sessions/${demoId}`,
      cached: true,
      model: effectiveModel,
    });
  });

  // Proxy demo-app bug toggle so the dashboard button works without CORS issues.
  app.post("/demo/toggle-bug", async (_req, reply) => {
    const demoUrl = (process.env.DEMO_APP_URL ?? "http://localhost:3100").replace(/\/+$/, "");
    try {
      const res = await fetch(`${demoUrl}/__toggle-bug`, { method: "POST", signal: AbortSignal.timeout(3_000) });
      const data = await res.json();
      return reply.code(200).send(data);
    } catch (err) {
      return reply.code(502).send({ error: `Demo app unreachable at ${demoUrl}: ${String(err)}` });
    }
  });

  return app;
}
