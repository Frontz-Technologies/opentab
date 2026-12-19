import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { RECEIPT_PNG, fillLineItem, pickFirstCategory } from "./helpers";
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

test("a typed expense with a file that matches one expense can add the file to it", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedBookedExpense(account.email);
  await gotoReady("/expenses/new");
  await typeExpense(page, TYPED.number);
  await page.locator('input[type="file"]').setInputFiles({
    name: "typed-receipt.png",
    mimeType: "image/png",
    buffer: RECEIPT_PNG,
  });
  await expect(page.getByText("typed-receipt.png")).toBeVisible();
  await page.getByTestId("expense-save").click();

  const panel = page.getByTestId("expense-match-panel");
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Add my file to it" }).click();

  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
  await expect(page.getByText("typed-receipt.png")).toBeVisible();
  await gotoReady("/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    1,
  );
});

test("a lost answer keeps the form, and Save again opens the saved expense once", async ({
  page,
  account: _account,
  gotoReady,
}) => {
  await gotoReady("/expenses/new");
  // The server saves, then the answer never reaches the page (first call only).
  let lost = false;
  await page.route("**/expenses/new", async (route) => {
    const request = route.request();
    if (
      lost ||
      request.method() !== "POST" ||
      !request.headers()["next-action"] ||
      // Other actions (a tax ID lookup) post to the same URL: lose only the save.
      !request.postData()?.includes("attemptId")
    ) {
      return route.continue();
    }
    lost = true;
    await route.fetch();
    return route.abort();
  });
  await typeExpense(page, "TYP-743-LOST");
  await page.getByTestId("expense-save").click();
  await expect(
    page.getByText(
      "Could not reach the server. Your entry is kept, press Save again.",
    ),
  ).toBeVisible();

  await page.getByTestId("expense-save").click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
  await expect(page.getByText("Already saved.")).toBeVisible();

  await gotoReady("/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    1,
  );
});
