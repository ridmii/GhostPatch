/**
 * Real-Chromium end-to-end check of the extension binding layer. NOT part of `demo-phase-3` (which needs no browser).
 * Loads extension/dist as an unpacked extension in Playwright's Chromium, drives the real popup and a real page,
 * then checks what reached POST /sessions and that the runner reproduces the bug from it.
 *
 * Run: npm run build:extension && npm run e2e:extension   (needs a normal, non-sandboxed shell)
 */
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { createApp } from "../demo-app/src/app.js";
import { buildServer } from "../server/src/app.js";
import { Store } from "../server/src/store.js";
import { deepDiff, withoutVolatile } from "../extension/test/synthetic.js";
import { readFileSync } from "node:fs";

const DEMO = "http://localhost:3100";
const API = "http://localhost:3000";
const dist = path.resolve("extension/dist");
const shots = path.resolve("extension/e2e-screenshots");
mkdirSync(shots, { recursive: true });

const checks: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });

async function main() {
  const demo: Server = await new Promise((resolve) => {
    const s = createApp({ bugEnabled: true }).listen(3100, () => resolve(s));
  });
  const store = new Store(":memory:");
  const api = buildServer(store);
  await api.listen({ port: 3000, host: "127.0.0.1" });
  const profile = mkdtempSync(path.join(os.tmpdir(), "ghostpatch-e2e-"));

  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", // new headless mode, which supports extensions
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 15_000 }));
    const extId = new URL(worker.url()).host;
    check("extension loaded and service worker started", !!extId, worker.url());

    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    const app = await context.newPage();
    const pageErrors: string[] = [];
    app.on("pageerror", (e) => pageErrors.push(e.message));
    await app.goto(DEMO);
    await app.bringToFront(); // the popup's "active tab" query must resolve to the app tab

    await popup.click("#record");
    await app.waitForLoadState("load");
    await popup.waitForFunction(() => document.getElementById("status")?.textContent?.startsWith("Recording"));

    // Real, trusted input events, typed key by key.
    await app.getByTestId("username").pressSequentially("demo");
    await app.getByTestId("password").pressSequentially("demo");
    await app.getByTestId("login-submit").click();
    for (const id of ["add-mug", "add-shirt", "add-sticker"]) await app.getByTestId(id).click();
    await app.getByTestId("checkout").click();
    await app.waitForURL("**/error");
    await app.waitForTimeout(500);

    await popup.screenshot({ path: path.join(shots, "popup-recording.png") });
    await popup.click("#bug");
    await popup.waitForSelector("#dashboard-link, .error", { timeout: 10_000 });
    await popup.screenshot({ path: path.join(shots, "popup-uploaded.png") });
    const linkText = await popup.locator("#result").innerText();
    check("popup shows a dashboard link after upload", (await popup.locator("#dashboard-link").count()) === 1, linkText);

    const list = (await (await fetch(`${API}/sessions`)).json()) as { id: string }[];
    check("exactly one session reached POST /sessions", list.length === 1, JSON.stringify(list));
    const { session } = (await (await fetch(`${API}/sessions/${list[0].id}`)).json()) as { session: Record<string, unknown> & { id: string; createdAt: string } };
    const { status: _s, ...recorded } = session;
    console.log(`Recorded session:\n${JSON.stringify(recorded, null, 2)}`);

    const fixture = JSON.parse(readFileSync("server/fixtures/checkout-bug.session.json", "utf8"));
    // The demo app answers GET /error with HTTP 500, and the extension rightly records that as a network failure.
    const expected = { ...fixture, networkFailures: [{ url: `${DEMO}/error`, status: 500 }] };
    const diff = deepDiff(withoutVolatile(expected), withoutVolatile(recorded as typeof fixture));
    console.log(`\nDiff, expected session vs. real recording (ignoring id, createdAt): ${diff.length ? "" : "none"}`);
    diff.forEach((d) => console.log(`  ${d}`));
    check("real recording matches the fixture (plus the 500 on /error as a network failure)", diff.length === 0, diff.join("; "));
    check("snapshots stored per step", store.countSnapshots(list[0].id) === (recorded.steps as unknown[]).length);

    const run = (await (
      await fetch(`${API}/sessions/${list[0].id}/replay`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
    ).json()) as { status: string; failureDetected: boolean; stepsExecuted: number; failureReason?: string };
    console.log(`\nRunner on the real recording: ${JSON.stringify(run)}`);
    check("runner reproduces the bug on the real recording", run.failureDetected && run.status === "fail", JSON.stringify(run));
  } finally {
    await context.close();
    await api.close();
    store.close();
    demo.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

main()
  .catch((err) => check("script ran without exception", false, err instanceof Error ? err.stack : String(err)))
  .then(() => {
    console.log("");
    for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : `  -> ${c.detail}`}`);
    const ok = checks.length > 0 && checks.every((c) => c.ok);
    console.log(`\nExtension e2e in real Chromium: ${ok ? "PASS" : "FAIL"}`);
    process.exit(ok ? 0 : 1);
  });
