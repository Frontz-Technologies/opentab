import { expect, test, type Page } from "@playwright/test";
import { registerTestUser } from "./helpers";
import { SEED_PERIOD, SEEDED, seedDocuments } from "./seed";

// Editing a saved expense: the Edit button, a plain save, and an expense whose
// total comes from a received document. The seeded rows come from e2e/seed.ts:
// they have no category, so the form must ask for one before it saves.

let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await registerTestUser(page);
  await seedDocuments();
});

test.afterAll(async () => {
  await page.close();
});

/** Opens the detail page of the seeded expense with this supplier number. */
async function openExpense(number: string) {
  await page.goto("/expenses");
  await page.getByText(number).first().click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
}

async function pickCategory() {
  await page
    .locator('button[aria-haspopup="listbox"]')
    .filter({ hasText: /select.*categor/i })
    .first()
    .click();
  await page.getByRole("option").first().click();
}

test("edits an expense and shows the change on the detail page", async () => {
  await openExpense(SEEDED.mismatch);
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.waitForURL(/\/edit$/);

  // The seeded expense has no category: the form refuses to save without one.
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Category is required" }),
  ).toBeVisible();

  await pickCategory();
  await page.locator("textarea").last().fill("Checked with the supplier");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
  await expect(page.getByText("Checked with the supplier")).toBeVisible();
});

test("an expense linked to a received document keeps its total", async () => {
  await openExpense(SEEDED.linked);
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.waitForURL(/\/edit$/);
  await expect(
    page.getByRole("note").filter({ hasText: "cannot be changed here" }),
  ).toBeVisible();

  await page.getByLabel("Unit price", { exact: true }).first().fill("200");
  await expect(
    page.getByRole("alert").filter({ hasText: "must stay" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeDisabled();
});

test("an unknown or malformed id gives not found", async () => {
  for (const id of ["not-a-uuid", "00000000-0000-4000-8000-000000000000"]) {
    for (const path of [`/expenses/${id}`, `/expenses/${id}/edit`]) {
      const response = await page.goto(path);
      expect(response?.status()).toBe(404);
    }
  }
});

test("adding a file on the To do row clears the missing receipt row", async () => {
  await page.goto(
    `/documents?tab=todo&from=${SEED_PERIOD.from}&to=${SEED_PERIOD.to}`,
  );
  const addButtons = page
    .locator("li")
    .filter({ hasText: SEEDED.duplicate })
    .getByRole("button", { name: "Add file" });
  await expect(addButtons).toHaveCount(1);

  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    addButtons.first().click(),
  ]);
  await chooser.setFiles({
    name: "receipt.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(`%PDF-1.4 e2e ${Date.now()}`),
  });
  await expect(addButtons).toHaveCount(0);
});

test("choosing a category on the To do row clears the missing category row", async () => {
  await page.goto(
    `/documents?tab=todo&from=${SEED_PERIOD.from}&to=${SEED_PERIOD.to}`,
  );
  const rows = page.locator("li").filter({ hasText: SEEDED.cancelled });
  const picker = rows.locator('button[aria-haspopup="listbox"]');
  await expect(picker).toHaveCount(1);

  await picker.click();
  await page.getByRole("option").first().click();
  await rows.getByRole("button", { name: "Save", exact: true }).click();
  await expect(picker).toHaveCount(0);
});

test("the missing VAT row has an Edit button that opens the form", async () => {
  await page.goto(
    `/documents?tab=todo&from=${SEED_PERIOD.from}&to=${SEED_PERIOD.to}`,
  );
  await page
    .locator("li")
    .filter({ hasText: SEEDED.noVat })
    .getByRole("link", { name: "Edit" })
    .first()
    .click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}\/edit$/);
});
