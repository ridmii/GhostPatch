import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const PID_FILE = path.resolve(".demo-pids.json");

const DEMO_PORT = Number(process.env.DEMO_PORT ?? 3100);
const SERVER_PORT = Number(process.env.PORT ?? 3000);
const DEMO_URL = `http://localhost:${DEMO_PORT}`;
const SERVER_URL = `http://localhost:${SERVER_PORT}`;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function killTree(child: ChildProcess): void {
  if (!child.pid || child.killed) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
}

async function waitForHttp200(url: string, label: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(500) });
      if (res.status === 200) return;
    } catch {
      // still booting
    }
    await sleep(150);
  }
  throw new Error(`${label} did not respond HTTP 200 at ${url} within ${timeoutMs}ms`);
}

async function main() {
  const skipBuild = process.argv.includes("--skip-build");
  if (!skipBuild) {
    console.log("Building dashboard (npm run build:web)...");
    const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
    const build = spawnSync(npmCmd, ["run", "build:web"], { stdio: "inherit", shell: true });
    if (build.status !== 0) process.exit(build.status ?? 1);
  }

  const tsxCli = path.resolve("node_modules/tsx/dist/cli.mjs");
  const children: ChildProcess[] = [];

  const shutdown = (code = 0) => {
    console.log("\nStopping GhostPatch demo processes...");
    for (const c of children) killTree(c);
    rmSync(PID_FILE, { force: true });
    process.exit(code);
  };
  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));

  const demoProc = spawn(process.execPath, [tsxCli, "src/index.ts"], {
    cwd: path.resolve("demo-app"),
    env: { ...process.env, PORT: String(DEMO_PORT), DEMO_BUG: "on" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  demoProc.stdout.on("data", (d) => process.stdout.write(`[demo-app] ${String(d)}`));
  demoProc.stderr.on("data", (d) => process.stderr.write(`[demo-app] ${String(d)}`));
  children.push(demoProc);

  const serverProc = spawn(process.execPath, [tsxCli, "server/src/index.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(SERVER_PORT), DEMO_APP_URL: DEMO_URL },
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverProc.stdout.on("data", (d) => process.stdout.write(`[server]   ${String(d)}`));
  serverProc.stderr.on("data", (d) => process.stderr.write(`[server]   ${String(d)}`));
  children.push(serverProc);

  // Record spawned PIDs so `npm run demo:stop` can stop them natively even where netstat/lsof is restricted.
  writeFileSync(
    PID_FILE,
    JSON.stringify({ launcher: process.pid, demoApp: demoProc.pid, server: serverProc.pid }),
    "utf8",
  );

  try {
    await Promise.all([
      waitForHttp200(`${DEMO_URL}/`, "demo-app"),
      waitForHttp200(`${SERVER_URL}/`, "GhostPatch server"),
    ]);

    const seedRes = await fetch(`${SERVER_URL}/demo/seed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: DEMO_URL }),
    });
    if (!seedRes.ok) throw new Error(`POST /demo/seed failed (HTTP ${seedRes.status})`);
    const seeded = (await seedRes.json()) as { id: string; url: string; model: string };

    console.log("\n========================================================");
    console.log("GhostPatch Demo Ready");
    console.log(`  Dashboard:    ${SERVER_URL}/`);
    console.log(`  Demo session: ${SERVER_URL}${seeded.url}`);
    console.log(`  Demo app:     ${DEMO_URL}/ (bug ON)`);
    console.log(`  Patch model:  ${seeded.model}`);
    console.log("  Press Ctrl-C to stop both servers cleanly.");
    console.log("========================================================\n");

    // Keep alive until Ctrl-C or either child exits unexpectedly.
    await new Promise<void>((resolve) => {
      demoProc.on("exit", () => resolve());
      serverProc.on("exit", () => resolve());
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    shutdown(1);
  }
  shutdown(0);
}

void main();
