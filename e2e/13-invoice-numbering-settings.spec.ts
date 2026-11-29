import { test, expect, type Page } from "@playwright/test";
import {
  registerTestUser,
  loginTestUser,
  createContact,
  pickClient,
  fillLineItem,
} from "./helpers";

// Smoke test: change the prefix in Settings, then create + publish
// an invoice, and assert the assigned number reflects the new
// prefix. Failure-surface coverage (placeholder grammar, schema
// validation) is in the unit tests:
//   apps/web/__tests__/invoicing-numbering-pattern.test.ts
//   apps/web/__tests__/invoicing-numbering-actions.test.ts
test.describe.configure({ mode: "serial", retries: 1 });

test.describe("Invoice numbering settings", () => {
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
    if (page) await page.close();
  });

  test("changing the prefix in Settings flows through to a published invoice's number", async () => {
    await page.goto("/settings/numbering");
    // Labels are not linked to inputs; the Prefix input follows its label.
    await page
      .getByText("Prefix", { exact: true })
      .locator("xpath=..")
      .locator("input")
      .first()
      .fill("ACME-");
    await page
      .getByRole("button", { name: /Save numbering settings/i })
      .click();
    // Toast or page-stay both fine; just give the action a beat.
    await page.waitForLoadState("networkidle");

    // Live preview reflects the change.
    await expect(page.getByTestId("numbering-preview").first()).toContainText(
      /^ACME-/,
    );

    // Seed minimum data: one client, one invoice, publish it.
    await createContact(page, {
      company: "Numbering Test Client",
      email: "numbering-client@test.com",
    });

    await page.goto("/invoices/new");
    await pickClient(page, "Numbering Test Client");
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, {
      name: "Numbering smoke item",
      qty: "1",
      price: "60",
    });
    await page.getByRole("button", { name: /Save|Draft/i }).click();
    await page.waitForURL("**/invoices", { timeout: 15000 });

    await page.getByText("Numbering Test Client").first().click();
    await page.waitForURL(/\/invoices\/[a-z0-9-]+/i, { timeout: 10000 });

    // The invoice was saved as a draft, and drafts always show Publish
    // (they get no number until published). Wait for the button with the
    // default timeout instead of probing once: isVisible() returns
    // immediately and ignores its timeout, so on a slow render it skipped
    // the publish and the list never showed an ACME- number.
    const publishBtn = page.getByRole("button", { name: /^Publish/i });
    await expect(publishBtn).toBeVisible();
    page.once("dialog", (d) => d.accept());
    await publishBtn.click();
    // The button disappears once the invoice leaves draft.
    await expect(publishBtn).toBeHidden();

    // The list should now show a number starting with ACME-.
    await page.goto("/invoices");
    await expect(page.getByText("Numbering Test Client").first()).toBeVisible();
    await expect(page.locator("text=/ACME-\\d+/").first()).toBeVisible({
      timeout: 10000,
    });
  });
});
