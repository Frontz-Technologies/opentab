import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";

test.describe.configure({ mode: "serial" });

test.describe("Last Year preset", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("PnL report has a Last Year preset button", async () => {
    await goReady(page, "/reports/pnl");
    const btn = page.getByRole("button", {
      name: /last year|πέρυσι|año pasado/i,
    });
    await expect(btn).toBeVisible();
    await btn.click();
  });
});
