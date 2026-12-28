import { test, expect } from "@playwright/test";

test.beforeEach(async ({ request }) => {
  await request.post("/__reset");
});

test("checkout with two items confirms the order", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("username").fill("demo");
  await page.getByTestId("password").fill("demo");
  await page.getByTestId("login-submit").click();
  await page.getByTestId("add-mug").click();
  await page.getByTestId("add-sticker").click();
  await expect(page.getByTestId("cart-count")).toHaveText("2");
  await page.getByTestId("checkout").click();
  await expect(page.getByTestId("order-confirmation")).toContainText("Total: $15.00");
});
