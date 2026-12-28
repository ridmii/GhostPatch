import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, "dist");
mkdirSync(dist, { recursive: true });

await build({
  entryPoints: ["hook", "content", "background", "popup"].map((n) => path.join(root, "src", "binding", `${n}.ts`)),
  outdir: dist,
  bundle: true,
  format: "iife",
  target: "chrome120",
  logLevel: "info",
});
for (const f of ["manifest.json", "popup.html"]) copyFileSync(path.join(root, f), path.join(dist, f));
console.log(`Extension built: ${dist}`);
