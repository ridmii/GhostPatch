import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

export function runServerTests(): { ok: boolean; output: string } {
  const files = readdirSync("server/test")
    .filter((f) => f.endsWith(".test.ts"))
    .map((f) => `server/test/${f}`);
  const r = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-reporter=spec", ...files], { encoding: "utf8" });
  return { ok: r.status === 0, output: `${r.stdout}${r.stderr}` };
}

if (process.argv[1]?.endsWith("run-server-tests.ts")) {
  const { ok, output } = runServerTests();
  console.log(output);
  process.exit(ok ? 0 : 1);
}
