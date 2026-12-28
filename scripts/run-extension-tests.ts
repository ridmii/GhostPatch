import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

/** Runs the extension's pure-layer unit tests with the Node test runner. Returns the exit code. */
export function runExtensionTests(): { ok: boolean; output: string } {
  const files = readdirSync("extension/test")
    .filter((f) => f.endsWith(".test.ts"))
    .map((f) => `extension/test/${f}`);
  const r = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-reporter=spec", ...files], { encoding: "utf8" });
  return { ok: r.status === 0, output: `${r.stdout}${r.stderr}` };
}

if (process.argv[1]?.endsWith("run-extension-tests.ts")) {
  const { ok, output } = runExtensionTests();
  console.log(output);
  process.exit(ok ? 0 : 1);
}
