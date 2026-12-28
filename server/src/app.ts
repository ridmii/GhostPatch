import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import { formatTrialLog, minimizeSession } from "./minimizer/minimizer.js";
import { runPatchWorkflow } from "./patcher/patcher.js";
import { formatLog, runSession } from "./runner/runner.js";
import { Store, type Run } from "./store.js";
import { generateTest, generatedTestRelativePath } from "./testgen/generator.js";
import { asSession, validateUpload } from "./validate.js";

export function buildServer(store: Store) {
  const app = Fastify({ bodyLimit: 50 * 1024 * 1024 });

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
        repoRoot: req.body?.repoRoot ?? process.cwd(),
        sandboxPort: req.body?.sandboxPort,
        testCode: generated?.testCode,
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

  return app;
}
