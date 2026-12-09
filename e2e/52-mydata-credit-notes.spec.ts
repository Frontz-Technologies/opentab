import { expect, test, type Page } from "@playwright/test";
import { registerTestUser, TEST_USER } from "./helpers";
import { seedSyncedCreditNotes } from "./mydata-sync-rows";

// Credit notes that a sync left in the app: a supplier credit note is a
// negative expense whose amounts cannot be edited, and an issued one is a
// read-only credit note. The rows are seeded; nothing here starts a sync or
// reaches the tax office.
const USER = {
  ...TEST_USER,
  name: "E2E Credit Notes",
  email: `e2e-credit-notes-${process.env.OPENTAB_E2E_RUN_ID ?? "local"}@opentab.dev`,
};

let page: Page;
let numbers: Awaited<ReturnType<typeof seedSyncedCreditNotes>>;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await registerTestUser(page, USER);
  numbers = await seedSyncedCreditNotes(USER.email);
});

test.afterAll(async () => {
  await page.close();
});

test("a supplier credit note shows as a negative expense with read-only amounts", async () => {
  await page.goto("/expenses");
  const row = page
    .getByText(numbers.expenseNumber)
    .filter({ visible: true })
    .first();
  await expect(row).toBeVisible();
  await row.click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
  await expect(
    page.getByText(/-\s?€\s?1,000\.00|-1,000\.00\s?€/).first(),
  ).toBeVisible();

  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.waitForURL(/\/edit$/);
  await expect(page.getByTestId("saved-amounts")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Enter line items" }),
  ).toHaveCount(0);
});

test("an external credit note says it is read-only", async () => {
  await page.goto("/credit-notes");
  await page
    .getByText(numbers.creditNoteNumber)
    .filter({ visible: true })
    .first()
    .click();
  await page.waitForURL(/\/credit-notes\/[0-9a-f-]{36}$/);
  await expect(
    page.getByText("Imported from myDATA. Read-only: it was issued elsewhere."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);
});
