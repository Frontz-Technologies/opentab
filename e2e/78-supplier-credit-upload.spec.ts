import { expect, test } from "./fixtures";
import { mockReceiptExtraction, RECEIPT_PNG } from "./helpers";

// A file read as a credit note belongs to the supplier credit form. The upload
// action is mocked: no AI provider is called.

const CREDIT_NOTE = {
  vendorName: "Returns Supplier",
  vendorVat: null,
  date: "2025-06-12",
  totalAmount: "30.00",
  netAmount: null,
  vatAmount: null,
  currency: "EUR",
  description: "Returned goods",
  categoryId: null,
  lineItems: [],
};

const FILE = {
  name: "credit.png",
  mimeType: "image/png",
  buffer: RECEIPT_PNG,
};

const REFUSAL = "This file is a credit note. Record it as a supplier credit.";

test("a credit note uploaded to the supplier credit form is saved with its file", async ({
  page,
  account: _account,
  gotoReady,
}) => {
  await mockReceiptExtraction(page, CREDIT_NOTE, { creditNote: true });
  await gotoReady("/expenses/new?credit");
  await page.locator('input[type="file"]').setInputFiles(FILE);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  // The file states no VAT rate: the form asks, it never picks one.
  await page.getByRole("button", { name: "No VAT", exact: true }).click();
  await page.getByTestId("expense-save").click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);

  await expect(
    page
      .getByRole("heading", { level: 1 })
      .locator("..")
      .getByText("Supplier credit", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Returns Supplier").first()).toBeVisible();
  await expect(page.getByText(/30[.,]00/).first()).toBeVisible();
  await expect(page.getByText("credit.png").first()).toBeVisible();
});

test("a credit note never fills the expense form", async ({
  page,
  account: _account,
  gotoReady,
}) => {
  await mockReceiptExtraction(page, CREDIT_NOTE, { creditNote: true });
  await gotoReady("/expenses/new");
  await page.locator('input[type="file"]').setInputFiles(FILE);

  await expect(
    page.getByRole("alert").filter({ hasText: REFUSAL }),
  ).toBeVisible();
  await expect(page.getByPlaceholder("Select or type a supplier")).toHaveValue(
    "",
  );
  await expect(
    page.getByRole("button", { name: "Upload Receipt" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "New supplier credit" }).click();
  await page.waitForURL(/\/expenses\/new\?credit=?$/);
});
