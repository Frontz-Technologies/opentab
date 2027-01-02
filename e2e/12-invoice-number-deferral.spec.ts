import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import { createContact } from "./helpers";
import { draftSale, publishDraft } from "./sale-form";

// Concurrent publish and idempotency: __tests__/invoicing-assign-number.test.ts.
test.describe.configure({ mode: "serial" });

test.describe("Invoice number deferral", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);

    // Seed a client.
    await createContact(page, {
      company: "Deferral Test Client",
      email: "deferral-client@test.com",
    });

    // Create draft invoice; the app opens its detail page after saving.
    await draftSale(page, {
      client: "Deferral Test Client",
      name: "Deferral smoke item",
      price: "75",
    });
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
    await publishDraft(page);

    // After publish: heading is the assigned number (matches INV-…
    // pattern) — no longer the draftHeading placeholder.
    await expect(
      page.getByRole("heading", { name: /^INV-/i, level: 1 }),
    ).toBeVisible({ timeout: 10000 });

    // Sanity: the row in the list now shows the number too.
    await goReady(page, "/invoices");
    await expect(page.getByText("Deferral Test Client").first()).toBeVisible();
    await expect(page.locator("text=/INV-\\d+/").first()).toBeVisible();
  });
});
