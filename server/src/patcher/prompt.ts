import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { FailureSignature } from "../types.js";

export interface SourceFile {
  /** Repo-relative POSIX path, e.g. "demo-app/public/app.js". */
  path: string;
  content: string;
}

export interface PatchPromptInput {
  testCode: string;
  failureSignature: FailureSignature;
  sourceFiles: SourceFile[];
  failureDescription?: string;
  retryFeedback?: string;
}

export const DEMO_SOURCE_FILES = [
  "demo-app/public/app.js",
  "demo-app/src/app.ts",
  "demo-app/public/index.html",
  "demo-app/public/error.html",
] as const;

export function readDemoSourceFiles(repoRoot: string): SourceFile[] {
  return DEMO_SOURCE_FILES.map((rel) => ({
    path: rel,
    content: readFileSync(path.resolve(repoRoot, rel), "utf8"),
  }));
}

export function formatFailureSignature(sig: FailureSignature): string {
  const parts: string[] = [];
  if (sig.consoleErrorMatches?.length) {
    parts.push(`console error contains ${sig.consoleErrorMatches.map((m) => JSON.stringify(m)).join(" OR ")}`);
  }
  if (sig.urlEquals !== undefined) parts.push(`url path equals ${JSON.stringify(sig.urlEquals)}`);
  if (sig.selectorPresent !== undefined) parts.push(`selector present ${JSON.stringify(sig.selectorPresent)}`);
  if (sig.selectorAbsent !== undefined) parts.push(`selector absent ${JSON.stringify(sig.selectorAbsent)}`);
  return parts.join(" AND ") || "unspecified failure signature";
}

export const DEFAULT_FAILURE_DESCRIPTION =
  "The client throws a TypeError when reading .total from a missing order summary. " +
  "The server omits the order summary when more than 2 items are in the cart. " +
  "The bug is controlled by a toggle (/__toggle-bug).";

export function buildPatchPrompt(input: PatchPromptInput): string {
  const sources = input.sourceFiles
    .map((f) => `=== FILE: ${f.path} ===\n${f.content.trimEnd()}\n=== END FILE: ${f.path} ===`)
    .join("\n\n");

  const sections = [
    "Propose a minimal fix. Output ONLY a unified diff against the files shown.",
    "",
    "Rules:",
    "- One diff, no prose, no markdown fences, no explanations.",
    "- Use standard git unified diff headers with repo-relative paths (e.g. --- a/demo-app/public/app.js and +++ b/demo-app/public/app.js).",
    "- Preserve all existing behavior except the fix.",
    "- Do NOT remove or disable the /__toggle-bug mechanism.",
    "- Do NOT change the server's response shape when the bug is on — the fix should guard against the missing data, not eliminate the toggle.",
    "- The fix must make the recorded failure signature no longer occur when the bug toggle is ON.",
    "",
    `Failure summary: ${input.failureDescription ?? DEFAULT_FAILURE_DESCRIPTION}`,
    `Failure signature: ${formatFailureSignature(input.failureSignature)}`,
    "",
    "=== FAILING PLAYWRIGHT TEST ===",
    input.testCode.trimEnd(),
    "=== END TEST ===",
    "",
    "=== SOURCE FILES ===",
    sources,
    "=== END SOURCE FILES ===",
  ];

  if (input.retryFeedback) {
    sections.push(
      "",
      "=== PREVIOUS ATTEMPT FAILED — FIX THESE ERRORS ===",
      input.retryFeedback.trimEnd(),
      "=== END PREVIOUS ATTEMPT ===",
    );
  }

  return `${sections.join("\n")}\n`;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
