import { expect, test } from "./fixtures";
import { ACTION_CARDS, seedActionCards } from "./card-actions-rows";

// Inbox cards show only the buttons that work. "Keep mine" attaches the
// record and leaves the user's expense as it is; a sale card only says "Mark
// as done".

test("keep mine clears the card and leaves the expense; a sale card has one button", async ({
  page,
  account,
  gotoReady,
}) => {
  const expenseId = await seedActionCards(account.email);
  await gotoReady("/inbox");

  const sale = page
    .locator("li")
    .filter({ hasText: ACTION_CARDS.saleNumber })
    .first();
  await expect(
    sale.getByRole("button", { name: "Mark as done" }),
  ).toBeVisible();
  await expect(sale.getByRole("button")).toHaveCount(1);

  const mismatch = page
    .locator("li")
    .filter({ hasText: ACTION_CARDS.mismatchNumber })
    .first();
  await mismatch.getByRole("button", { name: "Keep mine" }).click();
  await expect(page.getByRole("button", { name: "Keep mine" })).toHaveCount(0);

  await gotoReady("/inbox");
  await expect(page.getByRole("button", { name: "Keep mine" })).toHaveCount(0);

  await gotoReady(`/expenses/${expenseId}`);
  await expect(page.getByText(/100[.,]00/).first()).toBeVisible();
  await expect(page.getByText(/130[.,]00/)).toHaveCount(0);
  // The record was attached: its file is on the expense now.
  await expect(page.getByText(ACTION_CARDS.fileName)).toBeVisible();
});
