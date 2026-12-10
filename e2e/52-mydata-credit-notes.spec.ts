import { expect, test } from "./fixtures";
import { seedSyncedCreditNotes } from "./mydata-sync-rows";

// Credit notes that a sync left in the app: a supplier credit note is a
// negative expense whose amounts cannot be edited, and an issued one is a
// read-only credit note. The rows are seeded; nothing here starts a sync or
// reaches the tax office.
let numbers: Awaited<ReturnType<typeof seedSyncedCreditNotes>>;

test.beforeEach(async ({ account }) => {
  numbers = await seedSyncedCreditNotes(account.email);
});

test("a supplier credit note shows as a negative expense with read-only amounts", async ({
  page,
  gotoReady,
}) => {
  // The list prints no expense number, so open the seeded expense by id.
  await gotoReady(`/expenses/${numbers.expenseId}`);
  await expect(
    page.getByText(/-\s?€\s?1[.,]000[.,]00|-1[.,]000[.,]00\s?€/).first(),
  ).toBeVisible();

  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.waitForURL(/\/edit$/);
  await expect(page.getByTestId("saved-amounts")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Enter line items" }),
  ).toHaveCount(0);
});

test("an external credit note says it is read-only", async ({
  page,
  gotoReady,
}) => {
  await gotoReady("/credit-notes");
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
