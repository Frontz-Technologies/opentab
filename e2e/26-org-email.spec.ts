import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady, waitForHydration } from "./fixtures";

test.describe.configure({ mode: "serial" });

test.describe("Organisation contact email", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("settings/organisation persists a contact email", async () => {
    await goReady(page, "/settings/organisation");
    const emailInput = page.locator('input[name="email"]');
    await emailInput.fill("ops@example-org.test");
    await page.getByRole("button", { name: /save/i }).click();
    // Wait for the server action to finish before reloading.
    await expect(page.getByText(/saved successfully/i)).toBeVisible();
    await page.reload();
    await waitForHydration(page);
    await expect(emailInput).toHaveValue("ops@example-org.test");
  });
});
