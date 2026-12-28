export type GuardResult = { ok: true; filesTouched: string[] } | { ok: false; reason: string };

/** Strip accidental ```diff ... ``` markdown fences if an LLM includes them. */
export function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:diff|patch)?\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  return `${(fenced ? fenced[1] : trimmed).trimEnd()}\n`;
}

/**
 * Sanity check on a proposed unified diff before applying it to the sandbox.
 * Rejects malformed diffs, paths outside demo-app/, and "cheating" patches that
 * modify the /__toggle-bug handler or the server's > 2 items bug-injection branch.
 */
export function validatePatchDiff(diff: string): GuardResult {
  const normalized = diff.replace(/\r\n/g, "\n");
  if (!normalized.trim()) return { ok: false, reason: "diff is empty" };
  if (!/^---\s+/m.test(normalized) || !/^\+\+\+\s+/m.test(normalized) || !/^@@\s+/m.test(normalized)) {
    return { ok: false, reason: "output is not a valid unified diff (missing ---, +++, or @@ headers)" };
  }

  const lines = normalized.split("\n");
  const filesTouched: string[] = [];
  let currentFile = "";

  for (const line of lines) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).trim().replace(/^b\//, "");
      if (target === "/dev/null") continue;
      if (target.includes("..") || target.startsWith("/")) {
        return { ok: false, reason: `diff touches unsafe path: ${target}` };
      }
      const inDemo = target.startsWith("demo-app/") || target.startsWith("public/") || target.startsWith("src/");
      if (!inDemo) {
        return { ok: false, reason: `diff touches file outside demo-app/: ${target}` };
      }
      currentFile = target;
      if (!filesTouched.includes(target)) filesTouched.push(target);
      continue;
    }

    // Check added/removed lines and hunk headers for forbidden modifications.
    const isModifiedLine =
      (line.startsWith("+") && !line.startsWith("+++")) ||
      (line.startsWith("-") && !line.startsWith("---")) ||
      line.startsWith("@@");

    if (!isModifiedLine) continue;

    if (line.includes("__toggle-bug") || /\bbugEnabled\b/.test(line)) {
      return {
        ok: false,
        reason: `diff rejected by guardrail: modifies /__toggle-bug or bugEnabled (${currentFile || "unknown file"})`,
      };
    }

    if (
      (currentFile.endsWith("src/app.ts") || currentFile === "") &&
      (/\bBUG_CART_THRESHOLD\b/.test(line) || /\bcount\s*>\s*2\b/.test(line) || /\binjected\b/.test(line))
    ) {
      return {
        ok: false,
        reason: `diff rejected by guardrail: modifies server bug-injection branch in ${currentFile || "src/app.ts"}`,
      };
    }
  }

  if (filesTouched.length === 0) {
    return { ok: false, reason: "diff does not modify any files" };
  }

  return { ok: true, filesTouched };
}
