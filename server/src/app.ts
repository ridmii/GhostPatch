import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { formatLog, runSession } from "./runner/runner.js";
import { Store, type Run } from "./store.js";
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
    return { session, runs: store.listRuns(session.id) };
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

  return app;
}
