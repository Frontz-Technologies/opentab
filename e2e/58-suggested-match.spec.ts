import { expect, test } from "./fixtures";
import { SUGGESTION, seedSuggestion } from "./suggestion-rows";

// A new expense that looks like an older one gets a card. "Same document"
// moves the record to the older expense and removes the new one; "Different"
// keeps both.

test("Same document removes the new expense and attaches the file to the older one", async ({
  page,
  account,
  gotoReady,
}) => {
  const { draft } = await seedSuggestion(account.email, "A");
  await gotoReady("/inbox");

  const card = page.locator("li").filter({ hasText: draft }).first();
  await expect(
    card.getByText(`Possibly the same as ${SUGGESTION.olderNumber}`),
  ).toBeVisible();
  await card.getByRole("button", { name: "Same document" }).click();
  await expect(page.getByRole("button", { name: "Same document" })).toHaveCount(
    0,
  );

  await gotoReady("/inbox");
  await expect(page.getByText(draft)).toHaveCount(0);

  await gotoReady("/expenses");
  const rows = page.locator('[data-testid="expense-row"]:visible');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("100");
  await rows.first().click();
  await expect(page.getByText(SUGGESTION.fileName)).toBeVisible();
});

test("Different closes the card and keeps both expenses", async ({
  page,
  account,
  gotoReady,
}) => {
  const { draft } = await seedSuggestion(account.email, "B");
  await gotoReady("/inbox");

  const card = page.locator("li").filter({ hasText: draft }).first();
  await card.getByRole("button", { name: "Different" }).click();
  await expect(page.getByRole("button", { name: "Different" })).toHaveCount(0);

  await gotoReady("/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    2,
  );
});

test("Same document is refused when the two state different totals", async ({
  page,
  account,
  gotoReady,
}) => {
  const { draft } = await seedSuggestion(account.email, "A", "90.00");
  await gotoReady("/inbox");

  const card = page.locator("li").filter({ hasText: draft }).first();
  await card.getByRole("button", { name: "Same document" }).click();
  await expect(
    page.getByText("These two bills cannot be merged.", { exact: false }),
  ).toBeVisible();

  await gotoReady("/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    2,
  );
});
