import type { Page } from "@playwright/test";
import { seedBills } from "./bills";
import { expect, test } from "./fixtures";
import { fillLineItem } from "./helpers";
import { fillVat } from "./sale-form";

// A bill with two VAT rates and tax withheld, as a received record states it:
// its page, the payments typed on it, a supplier credit against it, and
// deleting it once paid. The form cannot type a withheld tax on a new bill, so
// the bill is booked through the app's own writers.

const EXPENSE_PAGE = /\/expenses\/[0-9a-f-]{36}$/;

/** 100.00 at 24 % with 20 % withheld, and 50.00 at 13 %. */
function seedBill(email: string): string {
  const [id] = seedBills({ email }, [
    {
      supplier: "Two Rates Supplier",
      number: "TWO-1",
      date: "2026-01-15",
      net: "100.00",
      vat: "24.00",
      rate: "24.00",
      withheldRate: "20.00",
      moreLines: [{ net: "50.00", vat: "6.50", rate: "13.00" }],
    },
  ]);
  return id;
}

/** A totals row of the expense page: the label and its amount share a box. */
const total = (page: Page, label: string) =>
  page.getByText(label, { exact: true }).last().locator("..");

const badge = (page: Page, text: string) =>
  page
    .getByRole("heading", { level: 1 })
    .locator("..")
    .getByText(text, { exact: true });

test("a bill with two rates and withheld tax is paid in two payments", async ({
  page,
  account,
  gotoReady,
}) => {
  const id = seedBill(account.email);
  await gotoReady(`/expenses/${id}`);

  await expect(
    page.getByRole("cell", { name: /^24([.,]00)?\s?%$/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /^13([.,]00)?\s?%$/ }),
  ).toBeVisible();
  await expect(total(page, "Subtotal")).toContainText(/150[.,]00/);
  await expect(total(page, "Tax")).toContainText(/30[.,]50/);
  await expect(total(page, "Withholding")).toContainText(/20[.,]00/);
  await expect(total(page, "Total")).toContainText(/180[.,]50/);
  await expect(total(page, "Amount payable")).toContainText(/160[.,]50/);
  await expect(badge(page, "Unpaid")).toBeVisible();

  const dialog = page.getByRole("dialog");
  const amount = dialog.getByLabel("Amount", { exact: true });
  const pay = page.getByRole("button", { name: "Record payment", exact: true });

  await pay.click();
  // What is owed, not the total with the withheld tax.
  await expect(amount).toHaveValue("160.50");
  await amount.fill("100");
  await dialog.getByRole("button", { name: "Record payment" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(badge(page, "Partly paid")).toBeVisible();
  await expect(total(page, "Open balance")).toContainText(/60[.,]50/);

  await pay.click();
  await expect(amount).toHaveValue("60.50");
  await dialog.getByRole("button", { name: "Record payment" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(badge(page, "Paid")).toBeVisible();
  await expect(pay).toHaveCount(0);
});

test("a supplier credit lowers what is owed on its bill", async ({
  page,
  account,
  gotoReady,
}) => {
  const id = seedBill(account.email);
  await gotoReady(`/expenses/${id}`);
  await page
    .getByRole("link", { name: "Add supplier credit", exact: true })
    .click();
  await page.waitForURL(`**/expenses/new?credit=${id}`);
  await expect(
    page.getByText(/This expense can still be credited .*160[.,]50/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await fillLineItem(page, { name: "Returned item", qty: "1", price: "50" });
  await fillVat(page, "0");
  await page.getByTestId("expense-save").click();
  await page.waitForURL(EXPENSE_PAGE);

  await expect(badge(page, "Supplier credit")).toBeVisible();
  await page.getByRole("link", { name: "TWO-1", exact: true }).click();
  await page.waitForURL(`**/expenses/${id}`);
  await expect(
    page.getByRole("heading", { name: "Supplier credits", exact: true }),
  ).toBeVisible();
  await expect(total(page, "Open balance")).toContainText(/110[.,]50/);
});

test("deleting a paid bill asks once and keeps it under Deleted", async ({
  page,
  account,
  gotoReady,
}) => {
  const id = seedBill(account.email);
  await gotoReady(`/expenses/${id}`);
  await page
    .getByRole("button", { name: "Record payment", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Record payment" }).click();
  await expect(badge(page, "Paid")).toBeVisible();

  const asked: string[] = [];
  page.on("dialog", (question) => {
    asked.push(question.message());
    void question.accept();
  });
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.waitForURL("**/expenses");
  expect(asked).toEqual([
    "This expense is paid. Delete it and void the payment too?",
  ]);
  const row = page
    .getByTestId("expense-row")
    .filter({ hasText: "Two Rates Supplier", visible: true });
  await expect(row).toHaveCount(0);
  await gotoReady("/expenses?status=void");
  await expect(row).toContainText("Deleted");
});
