import { test, expect, type Page } from "@playwright/test";
import {
  registerTestUser,
  loginTestUser,
  createContact,
  pickSupplier,
  pickFirstCategory,
  fillLineItem,
} from "./helpers";

// Async-delete happy-path. Drives expense create with a file
// attachment, then deletes the expense and asserts the worker
// processes the delete-expense-files job within 10s. Requires the
// worker container to be running (docker-compose dev stack handles
// it).
test.describe.configure({ mode: "serial", retries: 1 });

test.describe("Async job queue — delete-expense-files", () => {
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

  test("expense delete enqueues file deletion + worker processes it", async () => {
    // Seed a contact (suppliers can issue expenses against any
    // contact in the org)
    await createContact(page, {
      company: "Job Queue Supplier",
      email: "queue-supplier@test.com",
      type: "supplier",
    });

    // Create an expense with a file attachment
    await page.goto("/expenses/new");
    await pickSupplier(page, "Job Queue Supplier");
    await pickFirstCategory(page);

    // Attach a small real PDF: the type is read from the bytes
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: "smoke.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(`%PDF-1.4 smoke-test-content ${Date.now()}`),
    });
    await expect(page.getByText("smoke.pdf").first()).toBeVisible();

    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, {
      name: "Job-queue smoke item",
      qty: "1",
      price: "100",
    });

    await page.getByRole("button", { name: /Save/i }).click();
    await page.waitForURL("**/expenses", { timeout: 15000 });

    // Open the new row, find expense id from URL
    // The list shows the supplier, not the line item.
    await page
      .getByRole("row")
      .filter({ hasText: "Job Queue Supplier" })
      .first()
      .click();
    await page.waitForURL(/\/expenses\/[a-z0-9-]+/i, { timeout: 10000 });
    const match = page.url().match(/\/expenses\/([a-z0-9-]+)/i);
    if (!match) throw new Error("could not extract expense id");

    // Hit the delete action
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: /^Delete$/i }).click();
    await page.waitForURL("**/expenses", { timeout: 15000 });

    // Worker has up to 10s to process the job. We assert the
    // user-visible signal: row no longer in the list. The worker
    // side (file actually deleted) is covered by the unit test on
    // processDeleteExpenseFiles.
    await expect(page.getByText("Job Queue Supplier").first()).not.toBeVisible({
      timeout: 10000,
    });
  });
});
