import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const EXCLUDED_NAMES = new Set(["node_modules", "test-results", "playwright-report"]);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface SandboxServer {
  baseUrl: string;
  port: number;
  stop(): Promise<void>;
}

export interface CommandRun {
  ok: boolean;
  exitCode: number | null;
  output: string;
}

/** Copy demo-app/ to sandboxes/patch-<id>/ excluding node_modules and test artifacts, with an isolated git repo. */
export function createSandbox(repoRoot: string, patchId: string): string {
  const srcDir = path.resolve(repoRoot, "demo-app");
  const sandboxDir = path.resolve(repoRoot, "sandboxes", `patch-${patchId}`);
  rmSync(sandboxDir, { recursive: true, force: true });
  mkdirSync(sandboxDir, { recursive: true });

  cpSync(srcDir, sandboxDir, {
    recursive: true,
    filter: (src) => {
      const base = path.basename(src);
      if (EXCLUDED_NAMES.has(base)) return false;
      if (base.startsWith("ghostpatch-") && base.endsWith(".spec.ts")) return false;
      return true;
    },
  });

  // No-webServer Playwright config inside the sandbox so both generated and existing tests target BASE_URL.
  writeFileSync(
    path.join(sandboxDir, "playwright.sandbox.config.mjs"),
    [
      "export default {",
      '  testDir: "./tests",',
      "  workers: 1,",
      "  use: { baseURL: process.env.BASE_URL },",
      "};",
      "",
    ].join("\n"),
    "utf8",
  );

  // Isolated git repo so git apply / git diff / git checkout never touch the parent repo.
  const git = (args: string[]) =>
    spawnSync("git", args, { cwd: sandboxDir, encoding: "utf8" });
  git(["init", "-q"]);
  git(["config", "user.email", "ghostpatch@local"]);
  git(["config", "user.name", "GhostPatch"]);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "baseline"]);

  return sandboxDir;
}

/** Remove a sandbox directory (best-effort retry for Windows file locks). */
export async function removeSandbox(sandboxDir: string): Promise<void> {
  if (!existsSync(sandboxDir)) return;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      rmSync(sandboxDir, { recursive: true, force: true });
      return;
    } catch {
      await sleep(150);
    }
  }
  rmSync(sandboxDir, { recursive: true, force: true });
}

/** Strip leading demo-app/ prefixes from unified diff headers so git apply works inside the sandbox copy. */
export function normalizeDiffForSandbox(diff: string): string {
  return diff
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      if (line.startsWith("diff --git ")) {
        return line.replace(/a\/demo-app\//g, "a/").replace(/b\/demo-app\//g, "b/");
      }
      if (line.startsWith("--- a/demo-app/")) return `--- a/${line.slice("--- a/demo-app/".length)}`;
      if (line.startsWith("+++ b/demo-app/")) return `+++ b/${line.slice("+++ b/demo-app/".length)}`;
      if (line.startsWith("--- demo-app/")) return `--- ${line.slice("--- demo-app/".length)}`;
      if (line.startsWith("+++ demo-app/")) return `+++ ${line.slice("+++ demo-app/".length)}`;
      return line;
    })
    .join("\n");
}

/** Verify with git apply --check, then apply with git apply inside the isolated sandbox. */
export function applyDiffInSandbox(sandboxDir: string, diff: string): { ok: boolean; error?: string; appliedDiff?: string } {
  const normalized = normalizeDiffForSandbox(diff);
  const check = spawnSync("git", ["apply", "--check", "--recount", "-"], {
    cwd: sandboxDir,
    input: normalized,
    encoding: "utf8",
  });
  if (check.status !== 0) {
    return { ok: false, error: (check.stderr || check.stdout || "git apply --check failed").trim() };
  }

  const apply = spawnSync("git", ["apply", "--recount", "-"], {
    cwd: sandboxDir,
    input: normalized,
    encoding: "utf8",
  });
  if (apply.status !== 0) {
    return { ok: false, error: (apply.stderr || apply.stdout || "git apply failed").trim() };
  }

  const actual = spawnSync("git", ["diff"], { cwd: sandboxDir, encoding: "utf8" });
  return { ok: true, appliedDiff: actual.stdout };
}

/** Restore the sandbox to its unpatched baseline commit (used before a retry). */
export function resetSandboxFiles(sandboxDir: string): void {
  spawnSync("git", ["checkout", "--", "."], { cwd: sandboxDir, encoding: "utf8" });
}

/** Start the sandbox demo-app server on `port` and poll GET / until HTTP 200 (5s cap). */
export async function startSandboxServer(sandboxDir: string, port: number, repoRoot: string): Promise<SandboxServer> {
  const baseUrl = `http://localhost:${port}`;
  const tsxCli = path.resolve(repoRoot, "node_modules/tsx/dist/cli.mjs");
  const child = spawn(process.execPath, [tsxCli, "src/index.ts"], {
    cwd: sandboxDir,
    env: { ...process.env, PORT: String(port), DEMO_BUG: "on" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderr = "";
  let exited = false;
  let exitCode: number | null = null;
  child.stderr.on("data", (d) => (stderr += String(d)));
  child.on("close", (code) => {
    exited = true;
    exitCode = code;
  });

  const stop = async (): Promise<void> => {
    if (exited) return;
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      child.once("close", done);
      child.kill();
      setTimeout(() => {
        if (!exited && child.pid) {
          if (process.platform === "win32") {
            spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
          } else {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
          }
        }
        setTimeout(done, 200);
      }, 1_000);
    });
  };

  // Poll GET / until HTTP 200 (5s cap).
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`Sandbox server on port ${port} exited early (code=${exitCode}): ${stderr.trim()}`);
    }
    try {
      const res = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(500) });
      if (res.status === 200) return { baseUrl, port, stop };
    } catch {
      // still booting
    }
    await sleep(100);
  }

  await stop();
  throw new Error(`Sandbox server on port ${port} did not respond HTTP 200 within 5000ms. ${stderr.trim()}`);
}

/** Explicitly set the bug toggle on the sandbox server. */
export async function setSandboxBugToggle(baseUrl: string, on: boolean): Promise<boolean> {
  const res = await fetch(`${baseUrl}/__toggle-bug?set=${on ? "on" : "off"}`, {
    method: "POST",
    signal: AbortSignal.timeout(3_000),
  });
  if (!res.ok) throw new Error(`POST ${baseUrl}/__toggle-bug failed with HTTP ${res.status}`);
  const data = (await res.json()) as { bugEnabled?: boolean };
  return Boolean(data.bugEnabled);
}

/** Run specific Playwright spec files inside the sandbox using the no-webServer sandbox config. */
export function runSandboxPlaywright(
  sandboxDir: string,
  repoRoot: string,
  baseUrl: string,
  specFiles: string[],
): Promise<CommandRun> {
  const cli = path.resolve(repoRoot, "node_modules/@playwright/test/cli.js");
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [cli, "test", "--config=playwright.sandbox.config.mjs", ...specFiles, "--reporter=list"],
      {
        cwd: sandboxDir,
        env: { ...process.env, BASE_URL: baseUrl },
      },
    );
    let output = "";
    child.stdout.on("data", (d) => (output += String(d)));
    child.stderr.on("data", (d) => (output += String(d)));
    child.on("close", (exitCode) => resolve({ ok: exitCode === 0, exitCode, output }));
  });
}
