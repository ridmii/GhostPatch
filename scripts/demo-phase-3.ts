import type { Server } from "node:http";
import { runExtensionTests } from "./run-extension-tests.js";
import { readFileSync } from "node:fs";
import { createApp } from "../demo-app/src/app.js";
import { buildServer } from "../server/src/app.js";
import { Store } from "../server/src/store.js";
import { deepDiff, syntheticCheckoutPayload, withoutVolatile } from "../extension/test/synthetic.js";

const DEMO_PORT = 3198;
const API_PORT = 3199;
const checks: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });

async function main() {
  // 1. Unit tests for the pure layer.
  const unit = runExtensionTests();
  const pass = /ℹ pass (\d+)/.exec(unit.output)?.[1] ?? "?";
  const fail = /ℹ fail (\d+)/.exec(unit.output)?.[1] ?? "?";
  console.log(unit.output.split("\n").filter((l) => /^\s*(✔|✖|ℹ (tests|pass|fail))/.test(l)).join("\n"));
  check(`unit tests (pass=${pass}, fail=${fail})`, unit.ok, unit.output.slice(-2000));

  // 2. Synthetic DOM events -> pure layer -> session; diff against the hand-written fixture.
  const fixture = JSON.parse(readFileSync(new URL("../server/fixtures/checkout-bug.session.json", import.meta.url), "utf8"));
  const payload = syntheticCheckoutPayload();
  const diff = deepDiff(withoutVolatile(fixture), withoutVolatile(payload.session));
  console.log(`\nSchema/value diff, fixture vs extension output (ignoring id, createdAt): ${diff.length === 0 ? "none" : ""}`);
  diff.forEach((d) => console.log(`  ${d}`));
  console.log(`Extension-produced session:\n${JSON.stringify(payload.session, null, 2)}`);
  check("extension output identical to checkout-bug.session.json", diff.length === 0, diff.join("; "));

  // 3. Upload to a real POST /sessions (in-process server, in-memory SQLite), then replay with the runner.
  const demo: Server = await new Promise((resolve) => {
    const s = createApp({ bugEnabled: true }).listen(DEMO_PORT, () => resolve(s));
  });
  const store = new Store(":memory:");
  const api = buildServer(store);
  await api.listen({ port: API_PORT, host: "127.0.0.1" });
  const API = `http://127.0.0.1:${API_PORT}`;
  try {
    const post = (body: unknown) =>
      fetch(`${API}/sessions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    const up = await post(payload);
    check("POST /sessions accepts the extension payload (201)", up.status === 201, `HTTP ${up.status} ${await up.clone().text()}`);

    const stored = (await (await fetch(`${API}/sessions/${payload.session.id}`)).json()) as { session: Record<string, unknown> };
    const { status: _status, ...storedSession } = stored.session;
    check("stored session equals uploaded session", deepDiff(payload.session, storedSession).length === 0, deepDiff(payload.session, storedSession).join("; "));
    check(`snapshots stored separately, one per step (${payload.snapshots.length})`, store.countSnapshots(payload.session.id) === payload.snapshots.length);
    const snap = await (await fetch(`${API}/sessions/${payload.session.id}/snapshots/${payload.session.failureMarkerStep}`)).text();
    check("marker-step snapshot is the stored DOM", snap.includes('data-testid="checkout"'));

    const bad = await post({ session: { ...payload.session, steps: [] }, snapshots: [] });
    check("malformed upload is rejected loudly (400 with details)", bad.status === 400 && (await bad.text()).includes("details"));
    const dup = await post(payload);
    check("duplicate session id is rejected (409)", dup.status === 409);

    const replay = await fetch(`${API}/sessions/${payload.session.id}/replay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: `http://localhost:${DEMO_PORT}` }),
    });
    const run = (await replay.json()) as { status: string; failureDetected: boolean; stepsExecuted: number; failureReason?: string; log: string[]; durationMs: number };
    console.log(`\nRunner on extension-produced session: status=${run.status} failureDetected=${run.failureDetected} stepsExecuted=${run.stepsExecuted} durationMs=${run.durationMs}`);
    console.log(`  reason: ${run.failureReason}`);
    run.log.forEach((l) => console.log(`  ${l}`));
    check("runner reproduces the bug on the extension-produced session", run.failureDetected && run.status === "fail" && run.stepsExecuted === payload.session.steps.length, JSON.stringify(run));

    const runs = (await (await fetch(`${API}/sessions/${payload.session.id}`)).json()) as { runs: unknown[] };
    check("replay run is persisted and visible on the session", runs.runs.length === 1);
  } finally {
    await api.close();
    store.close();
    demo.close();
  }
}

main()
  .catch((err) => check("script ran without exception", false, err instanceof Error ? err.stack : String(err)))
  .then(() => {
    console.log("");
    for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : `  -> ${c.detail}`}`);
    const ok = checks.length > 0 && checks.every((c) => c.ok);
    console.log(`\nPhase 3 (automated, no Chrome): ${ok ? "PASS" : "FAIL"}`);
    process.exit(ok ? 0 : 1);
  });
