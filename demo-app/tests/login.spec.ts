import { test, expect } from "@playwright/test";

test.beforeEach(async ({ request }) => {
  await request.post("/__reset");
});

test("valid credentials show the shop", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("username").fill("demo");
  await page.getByTestId("password").fill("demo");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("shop-view")).toBeVisible();
});

test("invalid credentials show an error", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("username").fill("demo");
  await page.getByTestId("password").fill("wrong");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("login-error")).toHaveText("Invalid credentials");
});
