import path from "node:path";
import type { FailureSignature, Session, Step } from "../types.js";

/** Sanitize a session ID for safe filename use while keeping normal IDs (UUIDs, slugs) verbatim. */
export function sanitizeSessionId(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** Canonical relative path for a session's generated Playwright test. */
export function generatedTestRelativePath(sessionId: string): string {
  return path.posix.join("demo-app", "tests", `ghostpatch-${sanitizeSessionId(sessionId)}.spec.ts`);
}

/** Turn a Playwright selector into a short human-readable label for step comments. */
export function humanizeSelector(selector: string): string {
  const testId = /\[data-testid=(?:"([^"]+)"|'([^']+)')\]/.exec(selector);
  if (testId) return (testId[1] ?? testId[2]).replace(/[-_]+/g, " ");

  const role = /^role=[a-z-]+\[name=(?:"([^"]+)"|'([^']+)')\]$/i.exec(selector);
  if (role) return role[1] ?? role[2];

  const nameAttr = /\[name=(?:"([^"]+)"|'([^']+)')\]/.exec(selector);
  if (nameAttr) return (nameAttr[1] ?? nameAttr[2]).replace(/[-_]+/g, " ");

  const idSel = /^#([A-Za-z_][\w-]*)$/.exec(selector);
  if (idSel) return idSel[1].replace(/[-_]+/g, " ");

  return selector;
}

/** Produce a concise, readable summary of a failure signature for describe/test titles. */
export function summarizeSignature(sig: FailureSignature): string {
  const err = sig.consoleErrorMatches?.[0];
  if (err) {
    // Condense V8's verbose TypeError wording into a brief title while keeping the key detail.
    const propMatch = /^(\w+Error):\s+Cannot read properties of \w+ \(reading ('[^']+')\)/.exec(err);
    if (propMatch) return `${propMatch[1]} reading ${propMatch[2]}`;
    const firstLine = err.split("\n")[0].trim();
    return firstLine.length > 72 ? `${firstLine.slice(0, 69)}...` : firstLine;
  }
  if (sig.urlEquals) return `unexpected navigation to ${sig.urlEquals}`;
  if (sig.selectorPresent) return `unexpected element ${humanizeSelector(sig.selectorPresent)}`;
  if (sig.selectorAbsent) return `missing element ${humanizeSelector(sig.selectorAbsent)}`;
  return "recorded failure";
}

function stepComment(index: number, step: Step): string {
  switch (step.type) {
    case "navigate":
      return `// Step ${index} — navigate to ${step.url ?? "/"}`;
    case "type":
      return `// Step ${index} — type ${JSON.stringify(step.text ?? "")} into ${humanizeSelector(step.selector ?? "field")}`;
    case "click": {
      const label = humanizeSelector(step.selector ?? "element");
      const hasVerb = /^(add|click|submit|log\s?in|sign\s?in|open|close|save|delete|remove|buy)\b/i.test(label);
      return `// Step ${index} — ${hasVerb ? label : `click ${label}`}`;
    }
    case "keypress":
      return step.selector
        ? `// Step ${index} — press ${step.text ?? ""} on ${humanizeSelector(step.selector)}`
        : `// Step ${index} — press ${step.text ?? ""}`;
  }
}

/** Emit a clean JS string literal: prefer single quotes when the string contains double quotes (e.g. CSS selectors). */
function jsStr(s: string): string {
  if (!s.includes("'") && !s.includes("\\") && !s.includes("\n") && !s.includes("\r")) {
    return `'${s}'`;
  }
  return JSON.stringify(s);
}

function stepCode(step: Step): string {
  switch (step.type) {
    case "navigate": {
      const raw = step.url ?? "/";
      const pathPart = raw.startsWith("http://") || raw.startsWith("https://") ? new URL(raw).pathname + new URL(raw).search : raw;
      const normalized = pathPart.startsWith("/") ? pathPart : `/${pathPart}`;
      return `await page.goto(\`\${BASE_URL}${normalized.replace(/`/g, "\\`")}\`);`;
    }
    case "type":
      return `await page.fill(${jsStr(step.selector ?? "")}, ${jsStr(step.text ?? "")});`;
    case "click":
      return `await page.click(${jsStr(step.selector ?? "")});`;
    case "keypress":
      return step.selector
        ? `await page.locator(${jsStr(step.selector)}).press(${jsStr(step.text ?? "")});`
        : `await page.keyboard.press(${jsStr(step.text ?? "")});`;
  }
}

function buildAssertionLines(sig: FailureSignature): string[] {
  const lines: string[] = [];
  if (sig.consoleErrorMatches && sig.consoleErrorMatches.length > 0) {
    lines.push("const allErrors = [...consoleErrors, ...pageErrors];");
    if (sig.consoleErrorMatches.length === 1) {
      lines.push(
        `const matchedError = allErrors.find((e) =>`,
        `  e.includes(${jsStr(sig.consoleErrorMatches[0])})`,
        `);`,
      );
    } else {
      const patterns = sig.consoleErrorMatches.map((m) => jsStr(m)).join(", ");
      lines.push(
        `const errorPatterns = [${patterns}];`,
        `const matchedError = allErrors.find((e) => errorPatterns.some((p) => e.includes(p)));`,
      );
    }
    lines.push("expect(matchedError, `Unexpected runtime error: ${matchedError}`).toBeUndefined();");
  }

  if (sig.urlEquals !== undefined) {
    lines.push(
      `expect(new URL(page.url()).pathname, ${jsStr(`Unexpected redirect to ${sig.urlEquals}`)}).not.toBe(${jsStr(sig.urlEquals)});`,
    );
  }

  if (sig.selectorPresent !== undefined) {
    lines.push(
      `expect(await page.locator(${jsStr(sig.selectorPresent)}).count(), ${jsStr(`Unexpected element present: ${sig.selectorPresent}`)}).toBe(0);`,
    );
  }

  if (sig.selectorAbsent !== undefined) {
    lines.push(
      `expect(await page.locator(${jsStr(sig.selectorAbsent)}).count(), ${jsStr(`Expected element to remain present: ${sig.selectorAbsent}`)}).toBeGreaterThan(0);`,
    );
  }

  return lines;
}

/**
 * Pure, deterministic Playwright test generator.
 * Emits a standalone .spec.ts with literal values, no GhostPatch imports/helpers, and no webServer config.
 */
export function generateTest(session: Session): string {
  const baseUrl = session.appUrl.replace(/\/+$/, "");
  const summary = summarizeSignature(session.failureSignature);
  const needsConsole = (session.failureSignature.consoleErrorMatches?.length ?? 0) > 0;
  const indent = (line: string) => (line.length ? `    ${line}` : "");

  const bodyLines: string[] = [];
  if (needsConsole) {
    bodyLines.push(
      "const consoleErrors: string[] = [];",
      "const pageErrors: string[] = [];",
      "",
      "page.on('console', (msg) => {",
      "  if (msg.type() === 'error') consoleErrors.push(msg.text());",
      "});",
      "page.on('pageerror', (err) => {",
      "  pageErrors.push(`${err.name}: ${err.message}`);",
      "});",
      "",
    );
  }

  bodyLines.push(
    "// Reset the app before replaying",
    "const resetRes = await page.request.post(`${BASE_URL}/__reset`);",
    "expect(resetRes.ok(), `POST ${BASE_URL}/__reset failed with HTTP ${resetRes.status()}`).toBe(true);",
    "",
  );

  session.steps.forEach((step, idx) => {
    bodyLines.push(stepComment(idx, step), stepCode(step));
  });

  bodyLines.push(
    "",
    "// Give the app a moment to fire any pending console/navigation events",
    "await page.waitForTimeout(1500);",
    "",
    "// Assert the recorded failure signature did NOT occur",
    ...buildAssertionLines(session.failureSignature),
  );

  return [
    `// Auto-generated by GhostPatch for session ${session.id}. Do not edit by hand.`,
    "import { test, expect } from '@playwright/test';",
    "",
    `const BASE_URL = process.env.BASE_URL || ${jsStr(baseUrl)};`,
    "",
    `test.describe(${jsStr(`GhostPatch repro: ${summary}`)}, () => {`,
    `  test(${jsStr(`does not reproduce: ${summary}`)}, async ({ page }) => {`,
    ...bodyLines.map(indent),
    "  });",
    "});",
    "",
  ].join("\n");
}
