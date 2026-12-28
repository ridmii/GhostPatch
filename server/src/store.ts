import Database from "better-sqlite3";
import type { LlmCache, PatchRecord } from "./patcher/patcher.js";
import type { Session } from "./types.js";

export type RunKind = "replay" | "minimized" | "test" | "patch-verify";

export interface Run {
  id: string;
  sessionId: string;
  kind: RunKind;
  status: "pass" | "fail" | "error";
  stepsExecuted: number;
  failureDetected: boolean;
  durationMs: number;
  log: string[];
  failureReason?: string;
  errorMessage?: string;
  createdAt: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  app_url TEXT NOT NULL,
  status TEXT NOT NULL,
  session_json TEXT NOT NULL,
  minimal_session_json TEXT,
  minimization_json TEXT,
  generated_test_path TEXT,
  generated_test_code TEXT
);
CREATE TABLE IF NOT EXISTS snapshots (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  step_index INTEGER NOT NULL,
  html TEXT NOT NULL,
  PRIMARY KEY (session_id, step_index)
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  steps_executed INTEGER NOT NULL,
  failure_detected INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  log_json TEXT NOT NULL,
  failure_reason TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS patches (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  diff TEXT NOT NULL,
  cached INTEGER NOT NULL,
  model TEXT NOT NULL,
  verification_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS llm_cache (
  session_id TEXT NOT NULL,
  prompt_hash TEXT NOT NULL,
  diff TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_id, prompt_hash)
);
`;

export class Store {
  private db: Database.Database;

  constructor(file = ":memory:") {
    this.db = new Database(file);
    this.db.pragma("foreign_keys = ON");
    this.db.exec(SCHEMA);
    // Lightweight migration for existing SQLite files created before Phase 4.
    const cols = new Set(
      (this.db.prepare("PRAGMA table_info(sessions)").all() as { name: string }[]).map((c) => c.name),
    );
    if (!cols.has("minimal_session_json")) this.db.exec("ALTER TABLE sessions ADD COLUMN minimal_session_json TEXT");
    if (!cols.has("minimization_json")) this.db.exec("ALTER TABLE sessions ADD COLUMN minimization_json TEXT");
    if (!cols.has("generated_test_path")) this.db.exec("ALTER TABLE sessions ADD COLUMN generated_test_path TEXT");
    if (!cols.has("generated_test_code")) this.db.exec("ALTER TABLE sessions ADD COLUMN generated_test_code TEXT");
  }

  saveSession(session: Session, snapshots: string[]): void {
    const insertSession = this.db.prepare(
      "INSERT INTO sessions (id, created_at, app_url, status, session_json) VALUES (?, ?, ?, 'recorded', ?)",
    );
    const insertSnapshot = this.db.prepare("INSERT INTO snapshots (session_id, step_index, html) VALUES (?, ?, ?)");
    this.db.transaction(() => {
      insertSession.run(session.id, session.createdAt, session.appUrl, JSON.stringify(session));
      snapshots.forEach((html, i) => insertSnapshot.run(session.id, i, html));
    })();
  }

  /** Delete an existing session and its dependent rows (used by idempotent POST /demo/seed). */
  deleteSession(id: string): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM snapshots WHERE session_id = ?").run(id);
      this.db.prepare("DELETE FROM runs WHERE session_id = ?").run(id);
      this.db.prepare("DELETE FROM patches WHERE session_id = ?").run(id);
      this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    })();
  }

  getSession(id: string): (Session & { status: string }) | undefined {
    const row = this.db.prepare("SELECT status, session_json FROM sessions WHERE id = ?").get(id) as
      | { status: string; session_json: string }
      | undefined;
    return row && { ...(JSON.parse(row.session_json) as Session), status: row.status };
  }

  listSessions(): {
    id: string;
    createdAt: string;
    appUrl: string;
    status: string;
    steps: number;
    minimalSteps?: number;
    trialsExecuted?: number;
    minimizationDurationMs?: number;
    patchStatus?: string;
    model?: string;
  }[] {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.created_at, s.app_url, s.status, s.session_json, s.minimization_json,
                (SELECT p.model FROM patches p WHERE p.session_id = s.id ORDER BY p.created_at DESC LIMIT 1) AS patch_model,
                (SELECT p.verification_json FROM patches p WHERE p.session_id = s.id ORDER BY p.created_at DESC LIMIT 1) AS patch_verification
         FROM sessions s
         ORDER BY s.created_at DESC`,
      )
      .all() as {
      id: string;
      created_at: string;
      app_url: string;
      status: string;
      session_json: string;
      minimization_json: string | null;
      patch_model: string | null;
      patch_verification: string | null;
    }[];
    return rows.map((r) => {
      const min = r.minimization_json ? (JSON.parse(r.minimization_json) as { minimalStepCount?: number; trialsExecuted?: number; durationMs?: number }) : undefined;
      const ver = r.patch_verification ? (JSON.parse(r.patch_verification) as { status?: string }) : undefined;
      return {
        id: r.id,
        createdAt: r.created_at,
        appUrl: r.app_url,
        status: r.status,
        steps: (JSON.parse(r.session_json) as Session).steps.length,
        minimalSteps: min?.minimalStepCount,
        trialsExecuted: min?.trialsExecuted,
        minimizationDurationMs: min?.durationMs,
        patchStatus: ver?.status,
        model: r.patch_model ?? undefined,
      };
    });
  }

  getSnapshot(sessionId: string, stepIndex: number): string | undefined {
    const row = this.db.prepare("SELECT html FROM snapshots WHERE session_id = ? AND step_index = ?").get(sessionId, stepIndex) as
      | { html: string }
      | undefined;
    return row?.html;
  }

  countSnapshots(sessionId: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM snapshots WHERE session_id = ?").get(sessionId) as { n: number }).n;
  }

  saveRun(run: Run): void {
    this.db
      .prepare(
        `INSERT INTO runs (id, session_id, kind, status, steps_executed, failure_detected, duration_ms, log_json, failure_reason, error_message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id,
        run.sessionId,
        run.kind,
        run.status,
        run.stepsExecuted,
        run.failureDetected ? 1 : 0,
        run.durationMs,
        JSON.stringify(run.log),
        run.failureReason ?? null,
        run.errorMessage ?? null,
        run.createdAt,
      );
  }

  listRuns(sessionId: string): Run[] {
    const rows = this.db.prepare("SELECT * FROM runs WHERE session_id = ? ORDER BY created_at").all(sessionId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r.id as string,
      sessionId: r.session_id as string,
      kind: r.kind as RunKind,
      status: r.status as Run["status"],
      stepsExecuted: r.steps_executed as number,
      failureDetected: r.failure_detected === 1,
      durationMs: r.duration_ms as number,
      log: JSON.parse(r.log_json as string) as string[],
      failureReason: (r.failure_reason as string | null) ?? undefined,
      errorMessage: (r.error_message as string | null) ?? undefined,
      createdAt: r.created_at as string,
    }));
  }

  updateSessionStatus(id: string, status: string): void {
    this.db.prepare("UPDATE sessions SET status = ? WHERE id = ?").run(status, id);
  }

  saveMinimization(id: string, minimalSession: Session, summary: Record<string, unknown>): void {
    this.db
      .prepare("UPDATE sessions SET status = 'minimized', minimal_session_json = ?, minimization_json = ? WHERE id = ?")
      .run(JSON.stringify(minimalSession), JSON.stringify(summary), id);
  }

  getMinimization(id: string): { minimalSession: Session; summary: Record<string, unknown> } | undefined {
    const row = this.db
      .prepare("SELECT minimal_session_json, minimization_json FROM sessions WHERE id = ?")
      .get(id) as { minimal_session_json: string | null; minimization_json: string | null } | undefined;
    if (!row?.minimal_session_json || !row.minimization_json) return undefined;
    return {
      minimalSession: JSON.parse(row.minimal_session_json) as Session,
      summary: JSON.parse(row.minimization_json) as Record<string, unknown>,
    };
  }

  saveGeneratedTest(id: string, filePath: string, testCode: string): void {
    this.db
      .prepare("UPDATE sessions SET status = 'test-generated', generated_test_path = ?, generated_test_code = ? WHERE id = ?")
      .run(filePath, testCode, id);
  }

  getGeneratedTest(id: string): { filePath: string; testCode: string } | undefined {
    const row = this.db
      .prepare("SELECT generated_test_path, generated_test_code FROM sessions WHERE id = ?")
      .get(id) as { generated_test_path: string | null; generated_test_code: string | null } | undefined;
    if (!row?.generated_test_path || !row.generated_test_code) return undefined;
    return { filePath: row.generated_test_path, testCode: row.generated_test_code };
  }

  savePatch(patch: PatchRecord): void {
    const status = patch.verification.status === "passed" ? "patch-verified" : "patch-failed";
    this.db.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO patches (id, session_id, diff, cached, model, verification_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          patch.id,
          patch.sessionId,
          patch.diff,
          patch.cached ? 1 : 0,
          patch.model,
          JSON.stringify(patch.verification),
          patch.createdAt,
        );
      this.db.prepare("UPDATE sessions SET status = ? WHERE id = ?").run(status, patch.sessionId);
    })();
  }

  getLatestPatch(sessionId: string): PatchRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM patches WHERE session_id = ? ORDER BY created_at DESC LIMIT 1")
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: row.id as string,
      sessionId: row.session_id as string,
      diff: row.diff as string,
      cached: row.cached === 1,
      model: row.model as string,
      verification: JSON.parse(row.verification_json as string) as PatchRecord["verification"],
      createdAt: row.created_at as string,
    };
  }

  llmCache(): LlmCache {
    return {
      get: (sessionId, promptHash) => {
        const row = this.db
          .prepare("SELECT diff, model FROM llm_cache WHERE session_id = ? AND prompt_hash = ?")
          .get(sessionId, promptHash) as { diff: string; model: string } | undefined;
        return row;
      },
      set: (sessionId, promptHash, diff, model) => {
        this.db
          .prepare(
            "INSERT OR REPLACE INTO llm_cache (session_id, prompt_hash, diff, model, created_at) VALUES (?, ?, ?, ?, ?)",
          )
          .run(sessionId, promptHash, diff, model, new Date().toISOString());
      },
    };
  }

  close(): void {
    this.db.close();
  }
}
