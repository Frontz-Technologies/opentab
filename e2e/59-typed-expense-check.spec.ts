import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { fillLineItem, pickFirstCategory } from "./helpers";
import { TYPED, seedBookedExpense } from "./typed-expense-rows";

// A typed expense is checked against what the user already has. A match shows
// a panel before anything is saved; "Save as separate expense" saves it anyway.

async function typeExpense(page: Page, number: string) {
  await page.getByPlaceholder("Select or type a supplier").fill(TYPED.supplier);
  await page.getByPlaceholder("VAT / Tax ID").fill(TYPED.taxId);
  await pickFirstCategory(page);
  await page
    .getByText("Supplier invoice #")
    .locator("..")
    .locator("input")
    .fill(number);
  await page.getByRole("button", { name: "Add item" }).click();
  await fillLineItem(page, { name: "Office supplies", qty: "1", price: "50" });
}

test("a typed expense that matches shows a panel, and Save as separate expense keeps both", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedBookedExpense(account.email);
  await gotoReady("/expenses/new");
  await typeExpense(page, TYPED.number);
  await page.getByTestId("expense-save").click();

  const panel = page.getByTestId("expense-match-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(TYPED.number);
  await expect(page).toHaveURL(/\/expenses\/new/);

  await panel.getByRole("button", { name: "Save as separate expense" }).click();
  await page.waitForURL("**/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    2,
  );
});

test("a typed expense with another number saves without a panel", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedBookedExpense(account.email);
  await gotoReady("/expenses/new");
  await typeExpense(page, "TYP-743-2");
  await page.getByTestId("expense-save").click();
  await page.waitForURL("**/expenses");
  await expect(page.getByTestId("expense-match-panel")).toHaveCount(0);
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    2,
  );
});
