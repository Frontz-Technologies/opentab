import { expect, test } from "./fixtures";
import { seedExpenseWithPdfState } from "./pdf-status-rows";

// The rows are seeded: nothing here downloads from a provider.
test("shows that the PDF is being fetched, without a retry button", async ({
  page,
  account,
  gotoReady,
}) => {
  const id = await seedExpenseWithPdfState(
    account.email,
    "pending",
    `pending-${process.env.OPENTAB_E2E_RUN_ID}`,
  );
  await gotoReady(`/expenses/${id}`);
  await expect(
    page.getByText("Fetching the PDF from the provider."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("a failed fetch can be tried again and goes back to waiting", async ({
  page,
  account,
  gotoReady,
}) => {
  const id = await seedExpenseWithPdfState(
    account.email,
    "failed",
    `failed-${process.env.OPENTAB_E2E_RUN_ID}`,
  );
  await gotoReady(`/expenses/${id}`);
  await expect(
    page.getByText("Could not reach the provider after several tries."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByText("Fetching the PDF from the provider."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
});
