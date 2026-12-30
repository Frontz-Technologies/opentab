import { test, expect } from "./fixtures";

// Happy path: close a period, see it, reopen it. The refusals are unit tests
// (apps/web/__tests__/capabilities/fiscal-period-lock.test.ts).
test("closes a period after asking, then reopens it", async ({
  page,
  account: _account,
  gotoReady,
}) => {
  await gotoReady("/settings/periods");
  await page.getByLabel("From", { exact: true }).fill("2025-01-01");
  await page.getByLabel("To", { exact: true }).fill("2025-01-31");
  await page.getByRole("button", { name: "Close period" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("record or cancel a payment");
  await dialog.getByRole("button", { name: "Close period" }).click();
  await expect(dialog).toBeHidden();

  const row = page.getByRole("listitem").filter({ hasText: "31/01/2025" });
  await expect(row).toContainText("Closed by");
  await expect(row).toBeFocused();

  await row.getByRole("button", { name: "Reopen" }).click();
  await dialog.getByRole("button", { name: "Reopen period" }).click();
  await expect(row).toContainText("Reopened by");
  await expect(row).toContainText("Closed by");
  await expect(row).toBeFocused();
});
