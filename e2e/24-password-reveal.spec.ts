import type { Page } from "@playwright/test";
import { test, expect, goReady } from "./fixtures";

test.describe("Password reveal", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("login page reveal toggle flips input type", async () => {
    await goReady(page, "/login");
    const pwInput = page.locator("#password");
    await pwInput.fill("hunter2");
    await expect(pwInput).toHaveAttribute("type", "password");

    const reveal = page.getByRole("button", { name: /show password/i });
    await reveal.click();
    await expect(pwInput).toHaveAttribute("type", "text");

    const hide = page.getByRole("button", { name: /hide password/i });
    await hide.click();
    await expect(pwInput).toHaveAttribute("type", "password");
  });
});
