import { useCallback, useEffect, useState } from "react";
import { fetchSessionDetail, rerunPipeline, type SessionDetailResponse, type Step } from "../api";
import { CodeBlock, DiffBlock } from "../components/CodeViews";

function formatStepTarget(step: Step): string {
  if (step.type === "navigate") return step.url ?? "/";
  if (step.type === "type") return `${step.selector ?? ""} ← ${JSON.stringify(step.text ?? "")}`;
  if (step.type === "keypress") return `${step.text ?? ""} on ${step.selector ?? "page"}`;
  return step.selector ?? "";
}

function formatSignature(sig: SessionDetailResponse["session"]["failureSignature"]): string {
  const parts: string[] = [];
  if (sig.consoleErrorMatches?.length) parts.push(`console error contains ${JSON.stringify(sig.consoleErrorMatches[0])}`);
  if (sig.urlEquals) parts.push(`url path equals ${JSON.stringify(sig.urlEquals)}`);
  if (sig.selectorPresent) parts.push(`selector present ${sig.selectorPresent}`);
  if (sig.selectorAbsent) parts.push(`selector absent ${sig.selectorAbsent}`);
  return parts.join(" AND ") || "none";
}

function badgeFor(label: string, value: string, expectPass: boolean) {
  const good = expectPass ? value === "pass" : value === "fail";
  const cls = value === "not-run" ? "badge badge-slate" : good ? "badge badge-green" : "badge badge-red";
  const mark = value === "not-run" ? "" : good ? " ✓" : " ✗";
  return (
    <span className={cls} data-testid={`badge-${label.toLowerCase().replace(/\s+/g, "-")}`}>
      {label}: {value.toUpperCase()}
      {mark}
    </span>
  );
}

export function SessionDetail({ sessionId }: { sessionId: string }) {
  const [data, setData] = useState<SessionDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [rerunNote, setRerunNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const detail = await fetchSessionDetail(sessionId);
      setData(detail);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRerun = async () => {
    setRunning(true);
    setRerunNote(null);
    setError(null);
    try {
      const res = await rerunPipeline(sessionId);
      await load();
      const secs = (res.durationMs / 1000).toFixed(1);
      setRerunNote(
        `Completed in ${secs}s — patch ${res.patch.verification.status} (${res.patch.cached ? "cache hit" : "live LLM"}, model: ${res.patch.model})`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  if (error && !data) {
    return (
      <div className="card">
        <div className="error-box">{error}</div>
        <p><a href="#/">← Back to runs</a></p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="card">
        <span className="spinner" /> Loading session...
      </div>
    );
  }

  const { session, minimization, generatedTest, patch } = data;
  const isUnanalyzed = !minimization && !generatedTest && !patch;
  const origCount = session.steps.length;
  const minCount = minimization?.summary.minimalStepCount;

  return (
    <div className="stack" data-testid="session-detail">
      <div>
        <a href="#/" className="muted">← Back to all runs</a>
      </div>

      {/* Pipeline overview strip */}
      <div className="pipeline-strip" data-testid="pipeline-strip">
        <span>Original {origCount} steps</span>
        <span className="pipeline-arrow">→</span>
        <span>{minCount !== undefined ? `Minimal ${minCount} steps` : "Not minimized"}</span>
        <span className="pipeline-arrow">→</span>
        <span>{generatedTest ? "Playwright test ready" : "No test yet"}</span>
        <span className="pipeline-arrow">→</span>
        <span>
          {patch
            ? patch.verification.status === "passed"
              ? "Patch verified (before=FAIL, after=PASS)"
              : `Patch ${patch.verification.status}`
            : "No patch yet"}
        </span>
      </div>

      {/* Card 1: Session Summary */}
      <section className="card" data-testid="card-summary">
        <div className="card-header">
          <div>
            <h2 className="card-title">1. Session Summary</h2>
            <div className="mono muted">{session.id}</div>
          </div>
          <div className="row">
            <span className={session.status === "patch-verified" ? "badge badge-green" : session.status === "patch-failed" ? "badge badge-red" : "badge badge-slate"} data-testid="session-status">
              {session.status}
            </span>
            <button
              className="btn btn-primary"
              data-testid="rerun-button"
              disabled={running}
              onClick={() => void handleRerun()}
            >
              {running && <span className="spinner" data-testid="rerun-spinner" />}
              {running ? "Running pipeline..." : isUnanalyzed ? "Run pipeline" : "Rerun pipeline"}
            </button>
          </div>
        </div>
        <div className="stack" style={{ gap: 6, fontSize: 13.5 }}>
          <div><strong>App URL:</strong> <span className="mono">{session.appUrl}</span></div>
          <div><strong>Failure signature:</strong> <span className="mono">{formatSignature(session.failureSignature)}</span></div>
          <div><strong>Failure marker step:</strong> <span className="mono">#{session.failureMarkerStep}</span></div>
        </div>
        {rerunNote && <div className="badge badge-green" style={{ marginTop: 10 }} data-testid="rerun-result">{rerunNote}</div>}
        {error && <div className="error-box" style={{ marginTop: 10 }}>{error}</div>}
        {isUnanalyzed && (
          <p className="muted" style={{ marginTop: 12 }} data-testid="empty-analysis-note">
            This session has been recorded but not analyzed yet. Click <strong>Run pipeline</strong> to minimize the repro, generate a Playwright test, and verify a candidate patch.
          </p>
        )}
      </section>

      {/* Card 2: Original Steps */}
      <section className="card" data-testid="card-original-steps">
        <details open={isUnanalyzed}>
          <summary>2. Original Steps ({origCount} steps)</summary>
          <ol className="step-list">
            {session.steps.map((step, i) => (
              <li key={step.id} className="step-item">
                <span className="step-idx mono">#{i}</span>
                <span className="step-type mono">{step.type}</span>
                <span className="mono">{formatStepTarget(step)}</span>
              </li>
            ))}
          </ol>
        </details>
      </section>

      {/* Card 3: Minimal Repro */}
      {minimization && (
        <section className="card" data-testid="card-minimal-repro">
          <div className="card-header">
            <h2 className="card-title">3. Minimal Repro</h2>
            <span className="badge badge-green" data-testid="shrink-summary">
              {minimization.summary.originalStepCount} → {minimization.summary.minimalStepCount} steps in{" "}
              {minimization.summary.trialsExecuted} trials, {(minimization.summary.durationMs / 1000).toFixed(1)}s
            </span>
          </div>
          <ol className="step-list">
            {minimization.minimalSession.steps.map((step, i) => (
              <li key={step.id} className="step-item">
                <span className="step-idx mono">#{i}</span>
                <span className="step-type mono">{step.type}</span>
                <span className="mono">{formatStepTarget(step)}</span>
              </li>
            ))}
          </ol>
          <details style={{ marginTop: 12 }}>
            <summary>ddmin trial log ({minimization.summary.trials.length} trials)</summary>
            <pre className="code-block trial-log" data-testid="trial-log">
              {minimization.summary.trials
                .map(
                  (t) =>
                    `#${String(t.trial).padStart(2)} ${(t.kind === "baseline" ? "baseline" : `remove [${t.removedIndices.join(",")}]`).padEnd(18)} -> ${t.status.toUpperCase().padEnd(5)} (${t.decision}, ${t.durationMs}ms) ${t.reason}`,
                )
                .join("\n")}
            </pre>
          </details>
        </section>
      )}

      {/* Card 4: Generated Playwright Test */}
      {generatedTest && (
        <section className="card" data-testid="card-generated-test">
          <div className="card-header">
            <div>
              <h2 className="card-title">4. Generated Playwright Test</h2>
              <div className="mono muted">{generatedTest.filePath}</div>
            </div>
            <button
              className="btn btn-secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(`npx playwright test ${generatedTest.filePath}`);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? "Copied command!" : "Copy run command"}
            </button>
          </div>
          <CodeBlock code={generatedTest.testCode} />
        </section>
      )}

      {/* Card 5: Patch & Verification */}
      {patch && (
        <section className="card" data-testid="card-patch">
          <div className="card-header">
            <h2 className="card-title">5. Candidate Patch & Sandbox Verification</h2>
            <span className={patch.verification.status === "passed" ? "badge badge-green" : "badge badge-red"} data-testid="patch-status">
              {patch.verification.status}
            </span>
          </div>

          <div className="row" style={{ marginBottom: 12 }} data-testid="verification-badges">
            {badgeFor("before", patch.verification.beforePatchTestResult, false)}
            {badgeFor("after", patch.verification.afterPatchTestResult, true)}
            {badgeFor("other tests", patch.verification.otherTestsResult, true)}
            <span className="badge badge-slate mono" data-testid="badge-model">model: {patch.model}</span>
            <span className="badge badge-slate" data-testid="badge-cached">cached: {patch.cached ? "yes" : "no"}</span>
          </div>

          {patch.diff && <DiffBlock diff={patch.diff} />}

          {patch.verification.status !== "passed" && (
            <div className="error-box" style={{ marginTop: 12 }}>
              <strong>Verification failed ({patch.verification.status}):</strong>{" "}
              {patch.verification.errorMessage ?? "See attempt log."}
              {patch.verification.otherTestsOutput && `\n\n${patch.verification.otherTestsOutput}`}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
