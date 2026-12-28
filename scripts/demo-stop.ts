import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

const PORTS = [3000, 3100, 3101];
const PID_FILE = path.resolve(".demo-pids.json");

export function findListeningPids(ports: number[] = PORTS): Map<number, number[]> {
  const result = new Map<number, number[]>();
  for (const p of ports) result.set(p, []);

  if (process.platform === "win32") {
    // Omit "-p TCP" so both IPv4 (0.0.0.0:3000) and IPv6 ([::]:3100) listeners are included.
    const out = spawnSync("netstat", ["-ano"], { encoding: "utf8" }).stdout ?? "";
    for (const line of out.split(/\r?\n/)) {
      const m = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)/i.exec(line);
      if (!m) continue;
      const port = Number(m[1]);
      const pid = Number(m[2]);
      if (result.has(port) && pid > 0 && pid !== process.pid) {
        const list = result.get(port)!;
        if (!list.includes(pid)) list.push(pid);
      }
    }
  } else {
    for (const port of ports) {
      const out = spawnSync("lsof", ["-ti", `:${port}`], { encoding: "utf8" }).stdout ?? "";
      for (const token of out.trim().split(/\s+/).filter(Boolean)) {
        const pid = Number(token);
        if (pid > 0 && pid !== process.pid) result.get(port)!.push(pid);
      }
    }
  }
  return result;
}

function killPid(pid: number): void {
  try {
    process.kill(pid);
  } catch {
    // process may already be gone
  }
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  }
}

export function stopDemoPorts(ports: number[] = PORTS): number[] {
  const killed = new Set<number>();

  // 1. Kill PIDs recorded by `npm run demo` using native process.kill (works even when netstat is restricted).
  if (existsSync(PID_FILE)) {
    try {
      const rec = JSON.parse(readFileSync(PID_FILE, "utf8")) as Record<string, unknown>;
      for (const [label, value] of Object.entries(rec)) {
        if (typeof value === "number" && value > 0 && value !== process.pid && !killed.has(value)) {
          killPid(value);
          killed.add(value);
          console.log(`Stopped ${label} (PID ${value})`);
        }
      }
    } catch {
      // ignore malformed pid file
    }
    rmSync(PID_FILE, { force: true });
  }

  // 2. Belt-and-suspenders: also kill anything listening on ports 3000, 3100, 3101.
  const byPort = findListeningPids(ports);
  for (const [port, pids] of byPort.entries()) {
    for (const pid of pids) {
      if (killed.has(pid)) continue;
      killPid(pid);
      killed.add(pid);
      console.log(`Stopped PID ${pid} on port ${port}`);
    }
  }
  if (killed.size === 0) console.log(`No processes listening on ports ${ports.join(", ")}.`);
  return [...killed];
}

if (process.argv[1]?.endsWith("demo-stop.ts")) {
  stopDemoPorts();
}
