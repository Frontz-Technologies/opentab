import { test, expect, type Page } from "@playwright/test";
import { registerTestUser, loginTestUser } from "./helpers";

test.describe.configure({ mode: "serial" });

test.describe("Organisation contact email", () => {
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

  test("settings/organisation persists a contact email", async () => {
    await page.goto("/settings/organisation");
    // The organisation page renders two inputs named "email"; use the first.
    const emailInput = page.locator('input[name="email"]').first();
    await emailInput.fill("ops@example-org.test");
    await page.getByRole("button", { name: /save/i }).click();
    // Wait for the server action to finish before reloading.
    await expect(page.getByText(/saved successfully/i)).toBeVisible();
    await page.reload();
    await expect(page.locator('input[name="email"]').first()).toHaveValue(
      "ops@example-org.test",
    );
  });
});
