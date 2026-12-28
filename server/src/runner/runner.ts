import { chromium, type Browser, type Page } from "playwright";
import type { ReplayLogEntry, ReplayResult, Session, Step } from "../types.js";
import { evaluateSignature, type Detection } from "./detector.js";

export const REPLAY_TIMEOUT_MS = 15_000;
/** Per-step budget. Short on purpose: minimization trials often reference elements that no longer exist. */
export const STEP_TIMEOUT_MS = 2_000;
/** After the last step, how long to wait for the signature (async console error / redirect) to show up. */
export const SIGNAL_WAIT_MS = 3_000;
const SETTLE_CAP_MS = 3_000;

export interface RunOptions {
  /** Demo app origin. Defaults to session.appUrl. The runner never starts the app itself. */
  baseUrl?: string;
  /** Reuse a browser (a fresh context is still created per call). If omitted, one is launched and closed. */
  browser?: Browser;
  replayTimeoutMs?: number;
  stepTimeoutMs?: number;
}

export class AppUnreachableError extends Error {
  constructor(baseUrl: string, cause: string) {
    super(
      `Demo app is not reachable at ${baseUrl} (POST /__reset failed: ${cause}). ` +
        `Start it first with "npm run demo-app", or pass a different baseUrl.`,
    );
    this.name = "AppUnreachableError";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();

function resolveUrl(baseUrl: string, url: string): string {
  const u = new URL(url, baseUrl);
  return `${baseUrl}${u.pathname}${u.search}`;
}

function describeStep(step: Step): { action: string; target?: string } {
  switch (step.type) {
    case "navigate":
      return { action: "navigate", target: step.url };
    case "click":
      return { action: "click", target: step.selector };
    case "type":
      return { action: `type ${JSON.stringify(step.text)}`, target: step.selector };
    case "keypress":
      return { action: `keypress ${step.text}`, target: step.selector };
  }
}

async function execute(page: Page, baseUrl: string, step: Step, timeout: number): Promise<void> {
  const need = (v: string | undefined, name: string) => {
    if (v === undefined) throw new Error(`step ${step.id} (${step.type}) is missing "${name}"`);
    return v;
  };
  switch (step.type) {
    case "navigate":
      await page.goto(resolveUrl(baseUrl, need(step.url, "url")), { timeout, waitUntil: "load" });
      return;
    case "click":
      await page.locator(need(step.selector, "selector")).click({ timeout });
      return;
    case "type":
      await page.locator(need(step.selector, "selector")).fill(need(step.text, "text"), { timeout });
      return;
    case "keypress":
      if (step.selector) await page.locator(step.selector).press(need(step.text, "text"), { timeout });
      else await page.keyboard.press(need(step.text, "text"));
      return;
  }
}

/** Replay one session in a fresh browser context, after resetting the demo app. Deterministic; no LLM. */
export async function runSession(session: Session, opts: RunOptions = {}): Promise<ReplayResult> {
  const baseUrl = (opts.baseUrl ?? session.appUrl).replace(/\/+$/, "");
  const replayTimeout = opts.replayTimeoutMs ?? REPLAY_TIMEOUT_MS;
  const stepTimeout = opts.stepTimeoutMs ?? STEP_TIMEOUT_MS;
  const started = Date.now();
  const deadline = started + replayTimeout;
  const log: ReplayLogEntry[] = [];
  const consoleErrors: string[] = [];

  // 1. Reset app state. Unreachable app is a loud, thrown error, not a replay result.
  const resetStart = now();
  try {
    const res = await fetch(`${baseUrl}/__reset`, { method: "POST", signal: AbortSignal.timeout(3_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    const cause = err instanceof Error ? (err.cause as { code?: string; message?: string } | undefined) : undefined;
    throw new AppUnreachableError(baseUrl, cause?.code || cause?.message || (err instanceof Error ? err.message : String(err)));
  }
  log.push({ kind: "reset", action: "POST /__reset", target: baseUrl, ok: true, startedAt: resetStart, endedAt: now() });

  // 2. Fresh browser context.
  const ownBrowser = !opts.browser;
  const browser = opts.browser ?? (await chromium.launch());
  const context = await browser.newContext();
  const result: ReplayResult = {
    status: "pass",
    failureDetected: false,
    stepsExecuted: 0,
    consoleErrors,
    log,
    durationMs: 0,
  };

  try {
    const page = await context.newPage();
    let inflight = 0;
    page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
    page.on("pageerror", (e) => consoleErrors.push(`${e.name}: ${e.message}`));
    page.on("request", () => inflight++);
    page.on("requestfinished", () => inflight--);
    page.on("requestfailed", () => inflight--);

    /** Wait until the page has been quiet (no requests in flight) for two consecutive polls. */
    const settle = async () => {
      const until = Math.min(deadline, Date.now() + SETTLE_CAP_MS);
      await sleep(60);
      let quiet = 0;
      while (Date.now() < until && quiet < 2) {
        quiet = inflight > 0 ? 0 : quiet + 1;
        await sleep(40);
      }
    };

    const detect = (): Promise<Detection> =>
      evaluateSignature(session.failureSignature, {
        consoleErrors,
        urlPath: new URL(page.url()).pathname,
        selectorCount: (s) => page.locator(s).count(),
      });

    const lastIndex = session.steps.length - 1;
    for (let i = 0; i < session.steps.length; i++) {
      const step = session.steps[i];
      const { action, target } = describeStep(step);
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        result.status = "error";
        result.errorMessage = `replay exceeded ${replayTimeout}ms before step ${i}`;
        log.push({ kind: "step", index: i, action, target, ok: false, startedAt: now(), endedAt: now(), detail: result.errorMessage });
        break;
      }
      const startedAt = now();
      try {
        await execute(page, baseUrl, step, Math.min(stepTimeout, remaining));
        await settle();
      } catch (err) {
        const message = (err instanceof Error ? err.message : String(err)).split("\n")[0];
        result.status = "error";
        result.errorMessage = `step ${i} (${action}${target ? ` on ${target}` : ""}) could not run: ${message}`;
        log.push({ kind: "step", index: i, action, target, ok: false, startedAt, endedAt: now(), detail: message });
        break;
      }
      result.stepsExecuted = i + 1;
      log.push({ kind: "step", index: i, action, target, ok: true, startedAt, endedAt: now() });

      // Signals such as a redirect can land just after the final step, so wait for them only there.
      const detectStart = now();
      let detection = await detect();
      if (!detection.matched && i === lastIndex) {
        const signalDeadline = Math.min(deadline, Date.now() + SIGNAL_WAIT_MS);
        while (!detection.matched && Date.now() < signalDeadline) {
          await sleep(100);
          detection = await detect();
        }
      }
      if (detection.matched) {
        result.failureDetected = true;
        result.status = "fail";
        result.failureReason = detection.reason;
        result.matchedConsoleError = detection.matchedConsoleError;
        log.push({ kind: "detector", index: i, action: "failure signature", ok: true, startedAt: detectStart, endedAt: now(), detail: detection.reason });
        break;
      }
      if (i === lastIndex) {
        log.push({ kind: "detector", index: i, action: "failure signature", ok: false, startedAt: detectStart, endedAt: now(), detail: detection.reason });
      }
    }
  } finally {
    await context.close();
    if (ownBrowser) await browser.close();
    result.durationMs = Date.now() - started;
  }
  return result;
}

export function formatLog(result: ReplayResult): string[] {
  return result.log.map((e) => {
    const idx = e.index === undefined ? "  -" : String(e.index).padStart(3);
    const target = e.target ? ` ${e.target}` : "";
    const detail = e.detail ? `  [${e.detail}]` : "";
    return `${e.startedAt} ${e.kind.padEnd(8)} #${idx} ${e.ok ? "ok  " : "FAIL"} ${e.action}${target}${detail}`;
  });
}
