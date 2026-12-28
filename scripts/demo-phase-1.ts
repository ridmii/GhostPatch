import type { Server } from "node:http";
import { chromium, type Page } from "playwright";
import { createApp } from "../demo-app/src/app.js";

const PORT = 3199;
const BASE = `http://localhost:${PORT}`;
const checks: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });

async function shopFlow(page: Page, itemIds: string[]) {
  await page.goto(BASE);
  await page.getByTestId("username").fill("demo");
  await page.getByTestId("password").fill("demo");
  await page.getByTestId("login-submit").click();
  for (const id of itemIds) await page.getByTestId(`add-${id}`).click();
  await page.getByTestId("checkout").click();
}

async function main() {
  const server: Server = await new Promise((resolve) => {
    const s = createApp({ bugEnabled: true }).listen(PORT, () => resolve(s));
  });
  const browser = await chromium.launch();
  try {
    // Bug ON, 3 items: expect console error and redirect to /error.
    await fetch(`${BASE}/__reset`, { method: "POST" });
    await fetch(`${BASE}/__toggle-bug?set=on`);
    let page = await (await browser.newContext()).newPage();
    let errors: string[] = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await shopFlow(page, ["mug", "shirt", "sticker"]);
    await page.waitForURL("**/error");
    const hit = errors.find((e) => e.includes("TypeError") && e.includes("'total'"));
    check("bug ON, 3 items: console TypeError about 'total'", !!hit, hit ?? errors.join(" | "));
    check("bug ON, 3 items: navigated to /error", new URL(page.url()).pathname === "/error");

    // Bug ON, 2 items: below threshold, must work.
    await fetch(`${BASE}/__reset`, { method: "POST" });
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await shopFlow(page, ["mug", "sticker"]);
    await page.getByTestId("order-confirmation").waitFor();
    check("bug ON, 2 items: order confirmed, no console error", errors.length === 0, errors.join(" | "));

    // Bug OFF, 3 items: must work.
    await fetch(`${BASE}/__reset`, { method: "POST" });
    await fetch(`${BASE}/__toggle-bug?set=off`);
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await shopFlow(page, ["mug", "shirt", "sticker"]);
    await page.getByTestId("order-confirmation").waitFor();
    check("bug OFF, 3 items: order confirmed, no console error", errors.length === 0, errors.join(" | "));
  } finally {
    await browser.close();
    server.close();
  }
}

main()
  .catch((err) => check("script ran without exception", false, String(err)))
  .then(() => {
    for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : `  -> ${c.detail}`}`);
    const ok = checks.length > 0 && checks.every((c) => c.ok);
    console.log(`\nPhase 1: ${ok ? "PASS" : "FAIL"}`);
    process.exit(ok ? 0 : 1);
  });
