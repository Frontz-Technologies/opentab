import { test, expect, type Page } from "@playwright/test";
import {
  registerTestUser,
  loginTestUser,
  createContact,
  pickClient,
  fillLineItem,
} from "./helpers";

// Smoke test for the invoice-number-deferred-to-publish behaviour.
// Failure-surface coverage (idempotency + concurrent-publish race
// safety) is in the unit test at:
//   apps/web/__tests__/invoicing-assign-number.test.ts
// This spec exercises the full Server-Action flow through the UI:
// create draft → assert no number cell → publish → assert number
// assigned and the chip flipped from DRAFT to PUBLISHED.
test.describe.configure({ mode: "serial", retries: 1 });

test.describe("Invoice number deferral", () => {
  let page: Page;
  let invoiceId: string;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    try {
      await registerTestUser(page);
    } catch {
      await loginTestUser(page);
    }

    // Seed a client.
    await createContact(page, {
      company: "Deferral Test Client",
      email: "deferral-client@test.com",
    });

    // Create draft invoice.
    await page.goto("/invoices/new");
    await pickClient(page, "Deferral Test Client");
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, {
      name: "Deferral smoke item",
      qty: "1",
      price: "75",
    });
    await page.getByRole("button", { name: /Save|Draft/i }).click();
    await page.waitForURL("**/invoices", { timeout: 15000 });

    // Open the invoice detail to grab its id.
    await page.getByText("Deferral Test Client").first().click();
    await page.waitForURL(/\/invoices\/[a-z0-9-]+/i, { timeout: 10000 });
    const match = page.url().match(/\/invoices\/([a-z0-9-]+)/i);
    if (!match)
      throw new Error(`could not extract invoice id from ${page.url()}`);
    invoiceId = match[1];
  });

  test.afterAll(async () => {
    if (page) await page.close();
  });

  test("draft heading shows 'Draft Invoice' (no allocated number)", async () => {
    // Heading replaces the number with the draftHeading i18n string.
    await expect(
      page.getByRole("heading", { name: /Draft Invoice/i, level: 1 }),
    ).toBeVisible({ timeout: 10000 });
  });

  test("publish assigns a number atomically and flips the heading", async () => {
    // confirm() dialog: register the handler before the click.
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: /Publish/i }).click();
    await page.waitForLoadState("networkidle");

    // After publish: heading is the assigned number (matches INV-…
    // pattern) — no longer the draftHeading placeholder.
    await expect(
      page.getByRole("heading", { name: /^INV-/i, level: 1 }),
    ).toBeVisible({ timeout: 10000 });

    // Sanity: the row in the list now shows the number too.
    await page.goto("/invoices");
    await expect(page.getByText("Deferral Test Client").first()).toBeVisible();
    await expect(
      page.locator("text=/INV-\\d{4}-\\d{4}/").first(),
    ).toBeVisible();
  });
});
