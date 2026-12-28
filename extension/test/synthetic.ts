import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import {
  finishRecording,
  formatConsoleArgs,
  recordConsoleError,
  recordStep,
  serializeAction,
  startRecording,
  type RawAction,
  type UploadPayload,
} from "../src/pure/index.js";

export const shopDom = () =>
  new JSDOM(readFileSync(new URL("./fixtures/shop.html", import.meta.url), "utf8"), { url: "http://localhost:3100/" });

/**
 * Drive the pure layer exactly as the background worker does, using synthetic DOM events (no browser):
 * type with one input event per keystroke, a click into a field (must be ignored), clicks, then the page's console error.
 */
export function syntheticCheckoutPayload(): UploadPayload {
  const dom = shopDom();
  const doc = dom.window.document;
  const el = (testId: string) => doc.querySelector(`[data-testid="${testId}"]`)!;
  const snapshot = () => doc.documentElement.outerHTML;

  let state = startRecording({ tabId: 1, tabUrl: "http://localhost:3100/" });
  const feed = (raw: RawAction) => {
    const step = serializeAction(raw);
    if (step) state = recordStep(state, step, snapshot());
  };
  const typeInto = (testId: string, text: string) => {
    const input = el(testId) as HTMLInputElement;
    feed({ kind: "click", target: input });
    for (let i = 1; i <= text.length; i++) {
      input.value = text.slice(0, i);
      feed({ kind: "input", target: input });
    }
  };

  typeInto("username", "demo");
  typeInto("password", "demo");
  for (const id of ["login-submit", "add-mug", "add-shirt", "add-sticker", "checkout"]) {
    feed({ kind: "click", target: el(id) });
  }
  state = recordConsoleError(
    state,
    formatConsoleArgs([new TypeError("Cannot read properties of undefined (reading 'total')")]),
  );

  return finishRecording(state, {
    currentUrl: "http://localhost:3100/error",
    id: "synthetic-session",
    createdAt: "2026-12-28T00:00:00.000Z",
  });
}

/** Paths where `actual` differs from `expected`. Empty array means identical. */
export function deepDiff(expected: unknown, actual: unknown, path = "$"): string[] {
  if (typeof expected !== typeof actual || Array.isArray(expected) !== Array.isArray(actual) || (expected === null) !== (actual === null)) {
    return [`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
  }
  if (typeof expected !== "object" || expected === null) {
    return expected === actual ? [] : [`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
  }
  const e = expected as Record<string, unknown>;
  const a = actual as Record<string, unknown>;
  const keys = new Set([...Object.keys(e), ...Object.keys(a)]);
  return [...keys].flatMap((k) =>
    !(k in e) ? [`${path}.${k}: unexpected key`] : !(k in a) ? [`${path}.${k}: missing key`] : deepDiff(e[k], a[k], `${path}.${k}`),
  );
}

export const withoutVolatile = <T extends { id: string; createdAt: string }>(s: T) => ({ ...s, id: "<id>", createdAt: "<createdAt>" });
