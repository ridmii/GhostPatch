import { useEffect, useState } from "react";
import { fetchSessions, type SessionSummary } from "../api";

function stageBadgeClass(status: string): string {
  if (status === "patch-verified") return "badge badge-green";
  if (status === "patch-failed") return "badge badge-red";
  if (status === "shrinking" || status === "replaying") return "badge badge-amber";
  return "badge badge-slate";
}

function statusLine(s: SessionSummary): string {
  if (s.status === "patch-verified") return `Verified fix (${s.model ?? "unknown"})`;
  if (s.status === "patch-failed") return `Patch failed (${s.patchStatus ?? "error"})`;
  if (s.status === "test-generated") return "Playwright test generated";
  if (s.status === "minimized") return `Shrunk to ${s.minimalSteps ?? "?"} steps`;
  if (s.status === "shrinking") return "Running ddmin...";
  return "Recorded — ready to analyze";
}

export function RunsList({ onSelect }: { onSelect: (id: string) => void }) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const list = await fetchSessions();
        if (alive) {
          setSessions(list);
          setError(null);
          setLoaded(true);
        }
      } catch (err) {
        if (alive) {
          setError(err instanceof Error ? err.message : String(err));
          setLoaded(true);
        }
      }
    };
    void load();
    const id = setInterval(() => void load(), 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">Recorded Sessions</h2>
          <div className="muted">Auto-refreshes every 2s. Click any row to inspect the full repro and patch.</div>
        </div>
        <span className="badge badge-slate">{sessions.length} sessions</span>
      </div>

      {error && <div className="error-box">{error}</div>}

      {loaded && sessions.length === 0 ? (
        <p className="muted">
          No sessions recorded yet. Open the demo app with the GhostPatch extension, or use the <a href="#/demo">Demo launcher</a>.
        </p>
      ) : (
        <table data-testid="runs-table">
          <thead>
            <tr>
              <th>Session ID</th>
              <th>Created</th>
              <th>Stage</th>
              <th>Steps</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((s) => (
              <tr key={s.id} data-testid={`session-row-${s.id}`} onClick={() => onSelect(s.id)}>
                <td className="mono">{s.id}</td>
                <td className="muted">{new Date(s.createdAt).toLocaleString()}</td>
                <td>
                  <span className={stageBadgeClass(s.status)}>{s.status}</span>
                </td>
                <td className="mono">
                  {s.minimalSteps !== undefined ? `${s.steps} → ${s.minimalSteps}` : String(s.steps)}
                </td>
                <td>{statusLine(s)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
