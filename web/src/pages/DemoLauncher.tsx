import { useState } from "react";
import { rerunPipeline, seedDemoSession } from "../api";

export function DemoLauncher({ onOpenSession }: { onOpenSession: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runDemo = async () => {
    setBusy(true);
    setError(null);
    try {
      setStage("1/2 Seeding 14-step noisy checkout-bug session...");
      const { id } = await seedDemoSession();
      setStage("2/2 Running minimize → generate-test → sandbox patch verification...");
      await rerunPipeline(id);
      onOpenSession(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Demo Launcher</h2>
            <div className="muted">Run the full GhostPatch pipeline end-to-end on the 14-step noisy checkout bug fixture.</div>
          </div>
          <button className="btn btn-primary" disabled={busy} onClick={() => void runDemo()}>
            {busy && <span className="spinner" />}
            {busy ? "Running full demo..." : "Run full demo on checkout-bug-with-noise"}
          </button>
        </div>
        {stage && <p className="muted">{stage}</p>}
        {error && <div className="error-box">{error}</div>}
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Live Demo App Preview (http://localhost:3100)</h3>
          <a className="btn btn-secondary" href="http://localhost:3100" target="_blank" rel="noreferrer">
            Open in new tab
          </a>
        </div>
        <iframe
          src="http://localhost:3100"
          title="Ghost Shop Demo App"
          style={{ width: "100%", height: 420, border: "1px solid var(--border)", borderRadius: 8 }}
        />
      </div>
    </div>
  );
}
