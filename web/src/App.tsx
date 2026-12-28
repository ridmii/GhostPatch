import { useEffect, useState } from "react";
import { toggleDemoBug } from "./api";
import { DemoLauncher } from "./pages/DemoLauncher";
import { RunsList } from "./pages/RunsList";
import { SessionDetail } from "./pages/SessionDetail";

function parseHash(): { page: "runs" | "detail" | "demo"; id?: string } {
  const raw = window.location.hash.replace(/^#/, "") || "/";
  if (raw === "/demo") return { page: "demo" };
  const m = /^\/sessions\/([^/?#]+)/.exec(raw);
  if (m) return { page: "detail", id: decodeURIComponent(m[1]) };
  return { page: "runs" };
}

export function App() {
  const [route, setRoute] = useState(parseHash);
  const [bugState, setBugState] = useState<string | null>(null);

  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const navigate = (hash: string) => {
    window.location.hash = hash;
    setRoute(parseHash());
  };

  const handleToggleBug = async () => {
    try {
      const res = await toggleDemoBug();
      setBugState(res.bugEnabled ? "ON" : "OFF");
    } catch {
      setBugState("unreachable");
    }
  };

  return (
    <>
      <header className="topbar">
        <div className="topbar-left">
          <a href="#/" className="brand">GhostPatch</a>
          <a href="#/" className={`nav-link ${route.page === "runs" ? "active" : ""}`}>Runs</a>
          <a href="#/demo" className={`nav-link ${route.page === "demo" ? "active" : ""}`}>Demo</a>
        </div>
        <div className="topbar-right">
          <button className="btn btn-ghost" onClick={() => void handleToggleBug()} data-testid="toggle-bug-btn">
            Toggle bug{bugState ? `: ${bugState}` : ""}
          </button>
          <a className="btn btn-primary" href="http://localhost:3100" target="_blank" rel="noreferrer">
            Open demo app
          </a>
        </div>
      </header>

      <main className="container">
        {route.page === "runs" && <RunsList onSelect={(id) => navigate(`/sessions/${encodeURIComponent(id)}`)} />}
        {route.page === "detail" && route.id && <SessionDetail sessionId={route.id} />}
        {route.page === "demo" && <DemoLauncher onOpenSession={(id) => navigate(`/sessions/${encodeURIComponent(id)}`)} />}
      </main>
    </>
  );
}
