import { test, expect, type Page } from "@playwright/test";
import { registerTestUser, loginTestUser } from "./helpers";

// Typing 42.50 in a money field in the default (European) number format
// must give 42.50, not 4250, and typing 1.000 gives the same as pasting it.
test.describe("Money input", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    try {
      await registerTestUser(page);
    } catch {
      await loginTestUser(page);
    }
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("an invoice line reads 42.50 as 42,50 and keeps it after blur", async () => {
    await page.goto("/invoices/new");
    await page.getByRole("button", { name: "Add item" }).click();
    const price = page.getByLabel("Unit price", { exact: true }).last();

    // Typing key by key gives what a paste gives.
    // Like a user: click into the field, select it, type over it.
    await price.click();
    await page.keyboard.press("ControlOrMeta+A");
    await price.pressSequentially("42.50");
    await price.blur();
    await expect(price).toHaveValue("42,50");

    await price.click();
    await page.keyboard.press("ControlOrMeta+A");
    await price.pressSequentially("1.000");
    await expect(price).toHaveValue("1.000");
    await price.blur();
    await expect(price).toHaveValue("1.000");

    await price.click();
    await page.keyboard.press("ControlOrMeta+A");
    await price.pressSequentially("62.5");
    await price.blur();
    await expect(price).toHaveValue("62,5");

    await price.click();
    await page.keyboard.press("ControlOrMeta+A");
    await price.pressSequentially("1.234,56");
    await price.blur();
    await expect(price).toHaveValue("1.234,56");
  });
});
