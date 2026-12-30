import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import { createContact } from "./helpers";
import { draftSale, publishDraft } from "./sale-form";

// Smoke test: change the prefix in Settings, then create + publish
// an invoice, and assert the assigned number reflects the new
// prefix. Failure-surface coverage (placeholder grammar, schema
// validation) is in the unit tests:
//   apps/web/__tests__/invoicing-numbering-pattern.test.ts
//   apps/web/__tests__/invoicing-numbering-actions.test.ts
test.describe.configure({ mode: "serial" });

test.describe("Invoice numbering settings", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);
  });

  test.afterAll(async () => {
    if (page) await page.close();
  });

  test("changing the prefix in Settings flows through to a published invoice's number", async () => {
    await goReady(page, "/settings/numbering");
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

    await draftSale(page, {
      client: "Numbering Test Client",
      name: "Numbering smoke item",
      price: "60",
    });

    // Publish from the invoice's detail page: the confirm dialog and the
    // heading flip are handled by publishDraft.
    await publishDraft(page);

    // The list should now show a number starting with ACME-.
    await goReady(page, "/invoices");
    await expect(page.getByText("Numbering Test Client").first()).toBeVisible();
    await expect(page.locator("text=/ACME-\\d+/").first()).toBeVisible({
      timeout: 10000,
    });
  });
});
