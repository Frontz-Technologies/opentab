import { expect, test } from "./fixtures";
import {
  TYPED,
  seedUnnumberedExpense,
  typeExpense,
} from "./typed-expense-rows";

// A typed expense that may be one the user already has, without an invoice
// number on one side, saves and gets a "Possibly the same as" card. It never
// blocks the save. "Same document" removes the new expense.

test("a typed expense next to an unnumbered one saves with a card, and Same document removes it", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedUnnumberedExpense(account.email);
  await gotoReady("/expenses/new");
  await typeExpense(page, TYPED.number);
  await page.getByTestId("expense-save").click();
  // A save opens the saved expense; no panel stood in the way.
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
  await gotoReady("/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    2,
  );

  await gotoReady("/inbox");
  await expect(page.getByText(/Possibly the same as/)).toBeVisible();
  await page.getByRole("button", { name: "Same document" }).click();
  await expect(page.getByRole("button", { name: "Same document" })).toHaveCount(
    0,
  );

  await gotoReady("/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    1,
  );
});
