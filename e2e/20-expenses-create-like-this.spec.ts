import { test, expect, type Page } from "@playwright/test";
import {
  registerTestUser,
  loginTestUser,
  createContact,
  pickSupplier,
  pickFirstCategory,
  fillLineItem,
} from "./helpers";

test.describe.configure({ mode: "serial", retries: 1 });

test.describe("Expenses — Create like this", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    try {
      await registerTestUser(page);
    } catch {
      await loginTestUser(page);
    }

    // Seed a supplier contact so the source expense can reference it.
    await createContact(page, {
      company: "Clone-Source Supplier",
      email: "clone-src@test.com",
      type: "supplier",
    });
  });

  test.afterAll(async () => {
    if (page) await page.close();
  });

  test("clones an expense, forces today's date, saves a second one", async () => {
    // 1. Create the source expense.
    await page.goto("/expenses/new");

    await pickSupplier(page, "Clone-Source Supplier");
    await pickFirstCategory(page);

    // Add a line item.
    await page
      .getByRole("button", { name: /Add item|Προσθήκη|Añadir/i })
      .click();
    await fillLineItem(page, {
      name: "Cloud subscription",
      qty: "1",
      price: "50",
    });

    // Save the source expense.
    await page.getByRole("button", { name: /^Save$/i }).click();
    await page.waitForURL(/\/expenses$/, { timeout: 15000 });

    // 2. Open the source detail page.
    if (!/\/expenses\/[a-z0-9-]+$/i.test(page.url())) {
      await page.goto("/expenses");
      await page
        .getByRole("row")
        .filter({ hasText: /Clone-Source Supplier/ })
        .first()
        .click();
    }
    await page.waitForURL(/\/expenses\/[a-z0-9-]+$/i, { timeout: 10000 });

    // 3. Click "Create like this".
    await page
      .getByRole("link", {
        name: /Create like this|Δημιουργία παρόμοιου|Crear similar/i,
      })
      .click();
    await page.waitForURL(/\/expenses\/new\?from=/, { timeout: 5000 });

    // 4. Form pre-seeded; expenseDate is today (NOT the source's date).
    const today = new Date().toISOString().slice(0, 10);
    // The expenseDate input is rendered via DatePicker which mirrors via a
    // hidden <input name="expenseDate"> for FormData round-trip.
    await expect(
      page.getByRole("button", { name: /expense date/i }).first(),
    ).toContainText(today);

    // 5. Save the clone. The clone does not carry line items over, so add one.
    await page.getByRole("button", { name: /Add item/i }).click();
    await fillLineItem(page, { name: "Cloned item", qty: "1", price: "50" });
    await page.getByRole("button", { name: /^Save$/i }).click();
    await page.waitForURL(/\/expenses$/, { timeout: 15000 });

    // 6. List should have ≥ 2 rows referencing the supplier.
    await page.goto("/expenses");
    const rows = page
      .getByRole("row")
      .filter({ hasText: /Clone-Source Supplier/ });
    expect(await rows.count()).toBeGreaterThanOrEqual(2);
  });
});
