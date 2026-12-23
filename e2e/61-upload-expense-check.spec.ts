import { expect, test } from "./fixtures";
import {
  mockReceiptExtraction,
  pickFirstCategory,
  RECEIPT_PNG,
} from "./helpers";
import { TYPED, seedBookedExpense } from "./typed-expense-rows";

// A receipt that is read and matches a document the user has shows the panel
// before the form is filled in. The read is mocked; the check is real.

const today = new Date().toISOString().split("T")[0];
const readData = {
  vendorName: TYPED.supplier,
  vendorVat: TYPED.taxId,
  documentNumber: TYPED.number,
  date: today,
  totalAmount: "50.00",
  currency: "EUR",
  description: null,
  categoryId: null,
  // A line with its rate: one the document leaves out must be picked before Save.
  lineItems: [
    { name: "Service", quantity: "1", unitPrice: "50.00", taxRate: "0" },
  ],
};
const receiptFile = {
  name: "upload-receipt.png",
  mimeType: "image/png",
  buffer: RECEIPT_PNG,
};

test("a receipt that matches shows the panel before the form is filled, and Add my file attaches it", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedBookedExpense(account.email);
  await mockReceiptExtraction(page, readData);
  await gotoReady("/expenses/new");
  await page.locator('input[type="file"]').setInputFiles(receiptFile);

  const panel = page.getByTestId("expense-match-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(TYPED.number);
  await expect(page.getByPlaceholder("Select or type a supplier")).toHaveValue(
    "",
  );

  await panel.getByRole("button", { name: "Add my file to it" }).click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
  await expect(page.getByText("upload-receipt.png")).toBeVisible();
});

test("Use it as a new expense fills the form with the receipt's number, and Save shows no second panel", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedBookedExpense(account.email);
  await mockReceiptExtraction(page, readData);
  await gotoReady("/expenses/new");
  await page.locator('input[type="file"]').setInputFiles(receiptFile);
  await page
    .getByTestId("expense-match-panel")
    .getByRole("button", { name: "Use it as a new expense" })
    .click();

  await expect(page.getByTestId("expense-match-panel")).toHaveCount(0);
  await expect(page.getByPlaceholder("Select or type a supplier")).toHaveValue(
    TYPED.supplier,
  );
  await expect(
    page.getByText("Supplier invoice #").locator("..").locator("input"),
  ).toHaveValue(TYPED.number);

  // The read is over: the mock would also catch the Save, which is multipart too.
  await page.unroute("**/expenses/new");
  await pickFirstCategory(page);
  await page.getByTestId("expense-save").click();
  await page.waitForURL("**/expenses");
  await expect(page.getByTestId("expense-match-panel")).toHaveCount(0);
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    2,
  );
});
