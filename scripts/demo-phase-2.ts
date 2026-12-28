import { readFileSync } from "node:fs";
import { AppUnreachableError, formatLog, runSession } from "../server/src/runner/runner.js";
import type { ReplayResult, Session } from "../server/src/types.js";

const baseUrl = process.env.GHOSTPATCH_DEMO_URL ?? "http://localhost:3100";
const session: Session = JSON.parse(
  readFileSync(new URL("../server/fixtures/checkout-bug.session.json", import.meta.url), "utf8"),
);

const checks: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });

/** Everything that must be identical across replays; timestamps and durations are excluded. */
const fingerprint = (r: ReplayResult) =>
  JSON.stringify({
    status: r.status,
    failureDetected: r.failureDetected,
    stepsExecuted: r.stepsExecuted,
    failureReason: r.failureReason,
    matchedConsoleError: r.matchedConsoleError,
    log: r.log.map((e) => [e.kind, e.index, e.action, e.target, e.ok, e.detail]),
  });

function show(label: string, r: ReplayResult) {
  console.log(`\n=== ${label}: status=${r.status} failureDetected=${r.failureDetected} stepsExecuted=${r.stepsExecuted} durationMs=${r.durationMs}`);
  if (r.failureReason) console.log(`    reason: ${r.failureReason}`);
  if (r.matchedConsoleError) console.log(`    console error: ${r.matchedConsoleError}`);
  if (r.errorMessage) console.log(`    error: ${r.errorMessage}`);
  for (const line of formatLog(r)) console.log(`    ${line}`);
}

async function main() {
  // The harness chooses the toggle state; /__reset deliberately leaves it alone.
  await fetch(`${baseUrl}/__toggle-bug?set=on`).catch(() => undefined);

  const first = await runSession(session, { baseUrl });
  const second = await runSession(session, { baseUrl });
  show("run 1 (bug session)", first);
  show("run 2 (bug session, fresh context)", second);

  check("run 1 reproduces the failure", first.failureDetected && first.status === "fail");
  check("run 2 reproduces the failure", second.failureDetected && second.status === "fail");
  check("same stepsExecuted", first.stepsExecuted === second.stepsExecuted, `${first.stepsExecuted} vs ${second.stepsExecuted}`);
  check("same failure reason", first.failureReason === second.failureReason, `${first.failureReason} | ${second.failureReason}`);
  check("same console error", first.matchedConsoleError === second.matchedConsoleError);
  check("identical step-level logs", fingerprint(first) === fingerprint(second));
  check("signature needs both console error and /error", /reading 'total'.*AND.*"\/error"/.test(first.failureReason ?? ""), first.failureReason);

  // Control: with only 2 items the app works, so the detector must stay silent.
  const control = await runSession({ ...session, steps: session.steps.filter((s) => s.id !== "s6") }, { baseUrl });
  show("control (2 items, no bug expected)", control);
  check("control does not report a failure", !control.failureDetected && control.status === "pass");

  // Loud failure when the app is down.
  try {
    await runSession(session, { baseUrl: "http://localhost:3999" });
    check("unreachable app throws AppUnreachableError", false, "no error thrown");
  } catch (err) {
    check("unreachable app throws AppUnreachableError", err instanceof AppUnreachableError, String(err));
    console.log(`\nUnreachable-app message: ${(err as Error).message}`);
  }
}

main()
  .catch((err) => check("script ran without exception", false, err instanceof Error ? err.message : String(err)))
  .then(() => {
    console.log("");
    for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : `  -> ${c.detail}`}`);
    const ok = checks.length > 0 && checks.every((c) => c.ok);
    console.log(`\nPhase 2: ${ok ? "PASS" : "FAIL"}`);
    process.exit(ok ? 0 : 1);
  });
