import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import { createContact } from "./helpers";

// Credit-note CSV import happy-path. Credit-note imports require a
// contact to already exist (matching invoice import behaviour).
// The flow:
//   1. Create the contact via the existing contacts UI
//   2. Upload a 1-row credit-note CSV
//   3. Assert the row lands on /credit-notes
//   4. Re-import — confirm idempotency dedup
test.describe.configure({ mode: "serial" });

test.describe("Credit notes CSV import", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);
  });

  test.afterAll(async () => {
    if (page) await page.close();
  });

  test("import + re-import produces 1 created then 1 duplicate", async () => {
    // Seed a client first — credit-notes import requires the contact
    // to already exist (auto-create-missing-contact is v1.1).
    await createContact(page, {
      company: "CN Import Co",
      email: "cn-import@test.com",
    });

    await goReady(page, "/import/credit-notes");
    // The file total is the gross total: 1 x 50.00 at 24% is 62.00. A total
    // that fits only as tax-inclusive is refused.
    const csv =
      "credit note number,issue date,client,total,reason,item name,quantity,unit price,tax rate\n" +
      "CN-IMPORT-0001,2026-04-25,CN Import Co,62.00,return,Refund,1,50.00,24\n";

    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: "credit-notes.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    });

    // Continue commits the import and lands on the Done step.
    await page.getByRole("button", { name: /Continue/i }).click();
    await expect(page.getByText(/Import complete/i)).toBeVisible({
      timeout: 15000,
    });
    await goReady(page, "/credit-notes");

    await expect(page.getByText("CN-IMPORT-0001").first()).toBeVisible();

    // Re-import — same idempotency key → 0 created + 1 skipped.
    await goReady(page, "/import/credit-notes");
    await page.locator('input[type="file"]').setInputFiles({
      name: "credit-notes.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    });
    await page.getByRole("button", { name: /Continue/i }).click();
    await expect(page.getByText(/Skipped \(duplicate\)/i)).toBeVisible({
      timeout: 10000,
    });
  });
});
