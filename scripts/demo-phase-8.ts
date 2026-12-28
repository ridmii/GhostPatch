import { spawn, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { findListeningPids, stopDemoPorts } from "./demo-stop.js";

const checks: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const SERVER = "http://localhost:3000";
const DEMO = "http://localhost:3100";

async function isReachable(port: number): Promise<boolean> {
  try {
    await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(500) });
    return true;
  } catch {
    return false;
  }
}

async function main() {
  // Ensure clean ports before starting.
  stopDemoPorts([3000, 3100, 3101]);

  // 1. Start `npm run demo` (builds web/dist, boots demo-app:3100 + server:3000, seeds demo-checkout-bug).
  const tsxCli = path.resolve("node_modules/tsx/dist/cli.mjs");
  const demoProc = spawn(process.execPath, [tsxCli, "scripts/demo.ts"], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
  });

  let demoOut = "";
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`demo startup timed out:\n${demoOut}`)), 45_000);
    const onData = (d: Buffer) => {
      demoOut += String(d);
      if (demoOut.includes("GhostPatch Demo Ready")) {
        clearTimeout(timer);
        resolve();
      }
    };
    demoProc.stdout.on("data", onData);
    demoProc.stderr.on("data", onData);
    demoProc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`demo.ts exited early (code=${code}):\n${demoOut}`));
    });
  });

  try {
    await ready;
    check("npm run demo starts demo-app (3100) + server (3000) cleanly", true);

    // 2. Port check: only 3000 and 3100 listening (3101 idle).
    const [up3000, up3100, up3101] = await Promise.all([isReachable(3000), isReachable(3100), isReachable(3101)]);
    const pidsUp = findListeningPids([3000, 3100, 3101]);
    check(
      `Ports after startup: 3000=UP 3100=UP 3101=DOWN (netstat pids: ${JSON.stringify(Object.fromEntries(pidsUp))})`,
      up3000 && up3100 && !up3101,
      `3000=${up3000} 3100=${up3100} 3101=${up3101}`,
    );

    // 3. Seed is idempotent and fast (< 2s each).
    const t1 = Date.now();
    const s1 = await fetch(`${SERVER}/demo/seed`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const ms1 = Date.now() - t1;
    const state1 = await (await fetch(`${SERVER}/sessions/demo-checkout-bug`)).text();

    const t2 = Date.now();
    const s2 = await fetch(`${SERVER}/demo/seed`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const ms2 = Date.now() - t2;
    const state2 = await (await fetch(`${SERVER}/sessions/demo-checkout-bug`)).text();

    check(
      `Idempotent POST /demo/seed (< 2s each: ${ms1}ms, ${ms2}ms; identical state)`,
      s1.status === 200 && s2.status === 200 && ms1 < 2000 && ms2 < 2000 && state1 === state2,
      `statuses=${s1.status},${s2.status} ms=${ms1},${ms2} equal=${state1 === state2}`,
    );

    // 4. Cache hit on rerun: POST /sessions/demo-checkout-bug/rerun -> cached: true, < 30s.
    const rerunStart = Date.now();
    const rerunRes = await fetch(`${SERVER}/sessions/demo-checkout-bug/rerun`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const rerunWallMs = Date.now() - rerunStart;
    const rerunJson = (await rerunRes.json()) as {
      sessionId: string;
      durationMs: number;
      patch: { id: string; cached: boolean; model: string; verification: { status: string; beforePatchTestResult: string; afterPatchTestResult: string; otherTestsResult: string } };
    };
    const rerunSummary = {
      sessionId: rerunJson.sessionId,
      durationMs: rerunJson.durationMs,
      wallTimeMs: rerunWallMs,
      patch: {
        id: rerunJson.patch?.id,
        cached: rerunJson.patch?.cached,
        model: rerunJson.patch?.model,
        verification: rerunJson.patch?.verification,
      },
    };
    console.log(`\n=== POST /sessions/demo-checkout-bug/rerun ===\n${JSON.stringify(rerunSummary, null, 2)}`);
    check(
      `Rerun hits cache (cached=true) and passes in ${rerunWallMs}ms (< 30000ms)`,
      rerunRes.status === 200 &&
        rerunJson.patch?.cached === true &&
        rerunJson.patch?.verification?.status === "passed" &&
        rerunWallMs < 30_000,
      JSON.stringify(rerunSummary),
    );

    // 5. Rehearse DEMO.md walkthrough end-to-end in Playwright Chromium.
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await page.goto(`${SERVER}/`);
      await page.getByTestId("session-row-demo-checkout-bug").click();
      await page.getByTestId("session-detail").waitFor({ timeout: 5_000 });
      const shrink = await page.getByTestId("shrink-summary").innerText();
      const badges = await page.getByTestId("verification-badges").innerText();
      check(
        "DEMO.md dashboard walkthrough renders 14 -> 8 shrink and verified patch badges",
        shrink.includes("14 → 8") && badges.includes("before: FAIL") && badges.includes("after: PASS") && badges.includes("other tests: PASS"),
        `shrink=${shrink} | badges=${badges}`,
      );

      // Live demo app bug walkthrough (untouched by sandbox patch).
      const demoPage = await browser.newPage();
      const consoleErrors: string[] = [];
      demoPage.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
      await fetch(`${DEMO}/__reset`, { method: "POST" });
      await fetch(`${DEMO}/__toggle-bug?set=on`, { method: "POST" });
      await demoPage.goto(`${DEMO}/`);
      await demoPage.getByTestId("username").fill("demo");
      await demoPage.getByTestId("password").fill("demo");
      await demoPage.getByTestId("login-submit").click();
      for (const id of ["add-mug", "add-shirt", "add-sticker"]) await demoPage.getByTestId(id).click();
      await demoPage.getByTestId("checkout").click();
      await demoPage.waitForURL("**/error", { timeout: 5_000 });
      check(
        "DEMO.md live app walkthrough still triggers /error + TypeError (untouched by sandbox)",
        consoleErrors.some((e) => e.includes("reading 'total'")),
        consoleErrors.join(" | "),
      );
    } finally {
      await browser.close();
    }
  } finally {
    // 6. Stop everything cleanly and verify zero orphans on 3000/3100/3101.
    if (!demoProc.killed && demoProc.pid) {
      if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(demoProc.pid), "/T", "/F"], { stdio: "ignore" });
      else demoProc.kill("SIGTERM");
    }
    stopDemoPorts([3000, 3100, 3101]);
    await sleep(600);
    rmSync(path.resolve("demo-app/tests/ghostpatch-demo-checkout-bug.spec.ts"), { force: true });
    for (let i = 0; i < 5; i++) {
      try {
        rmSync(path.resolve("ghostpatch.sqlite"), { force: true });
        break;
      } catch {
        await sleep(200);
      }
    }
  }

  const [down3000, down3100, down3101] = await Promise.all([isReachable(3000), isReachable(3100), isReachable(3101)]);
  const pidsDown = findListeningPids([3000, 3100, 3101]);
  const anyLeft = down3000 || down3100 || down3101 || [...pidsDown.values()].some((list) => list.length > 0);
  check("npm run demo:stop leaves zero processes on 3000/3100/3101", !anyLeft, JSON.stringify({ down3000, down3100, down3101, pids: Object.fromEntries(pidsDown) }));

  // 7. Required docs exist and frozen demo-app/ is untouched.
  for (const doc of ["README.md", "DEMO.md", "DECISIONS.md", "extension/MANUAL.md"]) {
    check(`Doc exists: ${doc}`, existsSync(path.resolve(doc)));
  }
  const demoStatus = spawnSync("git", ["status", "--porcelain", "demo-app/"], { encoding: "utf8" }).stdout.trim();
  check("Frozen demo-app/ has zero modifications", demoStatus === "", demoStatus);
}

main()
  .catch((err) => check("script ran without exception", false, err instanceof Error ? err.stack : String(err)))
  .then(() => {
    console.log("");
    for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : `  -> ${c.detail}`}`);
    const ok = checks.length > 0 && checks.every((c) => c.ok);
    console.log(`\nPhase 8: ${ok ? "PASS" : "FAIL"}`);
    process.exit(ok ? 0 : 1);
  });
