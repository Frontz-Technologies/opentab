import { randomUUID } from "node:crypto";
import { expect, test } from "./fixtures";
import { seedSyncedCreditNotes } from "./mydata-sync-rows";
import { insertSale } from "./sale-document-rows";

// Credit notes that a sync left in the app: a supplier credit note is a
// negative expense whose amounts cannot be edited, and an issued one is a
// read-only credit note. The rows are seeded; nothing here starts a sync or
// reaches the tax office.
let numbers: Awaited<ReturnType<typeof seedSyncedCreditNotes>>;
let externalCreditNote: { id: string; number: string };

test.beforeEach(async ({ account }) => {
  numbers = await seedSyncedCreditNotes(account.email);
  // The issued credit note lives in the document tables: a fresh number per
  // call, like the seed above.
  const tag = randomUUID().slice(0, 8).toUpperCase();
  externalCreditNote = {
    number: `E2E-CN-SALE-${tag}`,
    id: await insertSale(account.email, {
      kind: "credit_note",
      number: `E2E-CN-SALE-${tag}`,
      status: "issued",
      issuer: "external",
      contactName: "E2E credited client",
      issueDate: new Date().toISOString().slice(0, 10),
      totals: {
        net: "806.45",
        vat: "193.55",
        gross: "1000.00",
        payable: "1000.00",
      },
      lines: [
        {
          description: "E2E credited client",
          quantity: "1",
          unitPrice: "806.45",
          net: "806.45",
          vatCategory: "S",
          vatRate: "24.00",
          vat: "193.55",
        },
      ],
    }),
  };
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
    .getByText(externalCreditNote.number)
    .filter({ visible: true })
    .first()
    .click();
  await page.waitForURL(new RegExp(`/credit-notes/${externalCreditNote.id}$`));
  // The read-only notice of the new screen.
  await expect(
    page.getByText(
      "This document was issued elsewhere and can't be changed here.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);
});
